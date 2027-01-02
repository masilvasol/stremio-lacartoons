'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { mock } = require('node:test');
const axios = require('axios');
const {
    UpstreamNotFoundError,
    isCubeEmbedUrl,
    isTurboUrl,
    extractCubeId,
    extractTurboSlug,
    parseTurboConfig,
    encryptSlug,
    decryptTracking,
    resolveFromUrl,
} = require('../cubeembed.js');

describe('cubeembed helpers', () => {
    test('detecta hosts y extrae ids/slugs', () => {
        assert.ok(isCubeEmbedUrl('https://cubeembed.rpmvid.com/#fm8vz'));
        assert.ok(isCubeEmbedUrl('https://cubeembed.com/?id=fm8vz'));
        assert.equal(isCubeEmbedUrl('https://example.com/#fm8vz'), false);

        assert.ok(isTurboUrl('https://turboembed.com/r5g1'));
        assert.ok(isTurboUrl('https://www.turbovio.com/embed/r5g1'));
        assert.equal(isTurboUrl('https://example.com/r5g1'), false);

        assert.equal(extractCubeId('https://cubeembed.rpmvid.com/#fm8vz'), 'fm8vz');
        assert.equal(extractCubeId('https://cubeembed.rpmvid.com/#fm8vz&foo=1'), 'fm8vz');
        assert.equal(extractCubeId('https://cubeembed.rpmvid.com/?id=fm8vz'), 'fm8vz');
        assert.equal(extractCubeId('https://example.com/#fm8vz'), null);

        assert.equal(extractTurboSlug('https://turboembed.com/r5g1'), 'r5g1');
        assert.equal(extractTurboSlug('https://turboembed.com/embed/r5g1?x=1'), 'r5g1');
    });

    test('parseTurboConfig lee los arrays de caracteres del JS', () => {
        const config = parseTurboConfig('var x=1;keyChars=["a","b","c"];saltChars=["d","e"];');
        assert.deepEqual(config, {
            keyChars: ['a', 'b', 'c'],
            saltChars: ['d', 'e'],
        });
        assert.throws(() => parseTurboConfig('var x=1;'), /keyChars/);
    });

    test('cifra y descifra el tracking con la misma clave/IV', () => {
        const config = {
            keyChars: ['a', 'b', 'c', 'd', 'e', 'f', '0', '1'],
            saltChars: ['x', 'y', 'z', '9'],
        };
        const now = Date.UTC(2026, 0, 2);
        const payload = { stream: { hls: 'https://cdn.example/master.m3u8' } };
        const hex = encryptSlug(JSON.stringify(payload), 'turboembed.com', config, now);

        assert.match(hex, /^[0-9a-f]+$/);
        assert.deepEqual(decryptTracking(hex, 'turboembed.com', config, now), payload);
        assert.throws(() => decryptTracking('zz', 'turboembed.com', config, now), /hexadecimal/);
        const notJson = encryptSlug('no-json', 'turboembed.com', config, now);
        assert.throws(() => decryptTracking(notJson, 'turboembed.com', config, now), /JSON/);
    });
});

describe('resolveFromUrl (turboembed)', () => {
    test('descarga config, descifra x-tracking y devuelve el HLS', async () => {
        const config = {
            keyChars: ['a', 'b', 'c', 'd', 'e', 'f', '0', '1'],
            saltChars: ['x', 'y', 'z', '9'],
        };
        let trackingHeader = '';
        const getMock = mock.method(axios, 'get', async (url) => {
            if (url === 'https://turboembed.com/') {
                return {
                    status: 200,
                    data: '<script type="module" src="/assets/index-TEST.js"></script>',
                };
            }
            if (url === 'https://turboembed.com/assets/index-TEST.js') {
                return {
                    status: 200,
                    data: `keyChars=${JSON.stringify(config.keyChars)};saltChars=${JSON.stringify(config.saltChars)};`,
                };
            }
            if (url.startsWith('https://turboembed.com/api/stream/tracking?')) {
                assert.match(url, /transport=body/);
                // Se cifra con la misma fecha del dia que usa el modulo.
                const hex = encryptSlug(
                    JSON.stringify({ stream: { hls: 'https://cdn.example/master.m3u8' } }),
                    'turboembed.com',
                    config
                );
                trackingHeader = hex;
                return { status: 204, headers: { 'x-tracking': hex }, data: '' };
            }
            if (url === 'https://cdn.example/master.m3u8') {
                return { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' }, data: '#EXTM3U\n#EXT-X-STREAM-INF:...\nvideo.m3u8' };
            }
            return { status: 404, headers: {}, data: '' };
        });

        try {
            const result = await resolveFromUrl('https://turboembed.com/r5g1');
            assert.ok(result, 'debe devolver un resultado');
            assert.equal(result.kind, 'm3u8');
            assert.equal(result.url, 'https://cdn.example/master.m3u8');
            assert.equal(result.headers.Referer, 'https://turboembed.com/');
            assert.ok(trackingHeader);
        } finally {
            getMock.mock.restore();
        }
    });
});

describe('cubeembed resolve', () => {
    test('convierte un 404 upstream en UpstreamNotFoundError', async () => {
        const getMock = mock.method(axios, 'get', async (url) => {
            assert.match(url, /\/api\/public\/resolve\?file1=xhqt8/);
            return { status: 404, data: { ok: false, error: 'not found' } };
        });

        try {
            await assert.rejects(
                () => resolveFromUrl('https://cubeembed.rpmvid.com/#xhqt8'),
                err => err instanceof UpstreamNotFoundError && err.code === 'UPSTREAM_NOT_FOUND' && err.status === 404
            );
        } finally {
            getMock.mock.restore();
        }
    });
});
