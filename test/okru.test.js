'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { createOkRuExtractor, isTransientYtDlpError } = require('../okru.js');

describe('createOkRuExtractor', () => {
    const okHeaders = {
        Referer: 'https://ok.ru/',
        Origin: 'https://ok.ru',
        'User-Agent': 'LACartoons-Test',
    };

    function buildExtractor(formats, title = 'La vaca y el pollito') {
        const proxyCalls = [];
        const extract = createOkRuExtractor({
            ytdlp: {
                getFormatsAsync: async () => ({ title, formats }),
            },
            proxyUrl: (url, kind, headers) => {
                proxyCalls.push({ url, kind, headers });
                return `https://proxy.test/p/${kind}?u=${encodeURIComponent(url)}`;
            },
            headers: okHeaders,
            logger: { warn: () => {} },
        });
        return { extract, proxyCalls };
    }

    test('no falla cuando un formato no trae http_headers y agrega los de ok.ru', async () => {
        const { extract, proxyCalls } = buildExtractor([
            { protocol: 'm3u8_native', url: 'https://ok.ru/v720.m3u8', height: 720 },
            {
                protocol: 'm3u8_native',
                url: 'https://ok.ru/v480.m3u8',
                height: 480,
                http_headers: { Referer: 'https://otro.example/', Cookie: 'sid=1' },
            },
        ]);

        const streams = await extract('https://ok.ru/videoembed/123');

        const native = streams.filter(s => s.name === 'LACartoons');
        const proxied = streams.filter(s => s.name === 'LACartoons (proxy)');
        assert.equal(native.length, 2);
        assert.equal(proxied.length, 2);

        assert.equal(native[0].title.startsWith('720p'), true);
        assert.deepEqual(native[0].behaviorHints.proxyHeaders.request, okHeaders);

        assert.equal(native[1].title.startsWith('480p'), true);
        assert.deepEqual(native[1].behaviorHints.proxyHeaders.request, {
            ...okHeaders,
            Referer: 'https://ok.ru/',
            Cookie: 'sid=1',
        });

        assert.equal(proxyCalls.length, 2);
        assert.equal(proxyCalls[0].kind, 'm3u8');
        assert.equal(proxyCalls[0].headers.Referer, 'https://ok.ru/');
        assert.equal(proxyCalls[1].headers.Cookie, 'sid=1');
    });

    test('filtra calidades mayores a 720p y duplicadas', async () => {
        const { extract } = buildExtractor([
            { protocol: 'm3u8_native', url: 'https://ok.ru/v1080.m3u8', height: 1080 },
            { protocol: 'm3u8_native', url: 'https://ok.ru/v720a.m3u8', height: 720 },
            { protocol: 'm3u8_native', url: 'https://ok.ru/v720b.m3u8', height: 720 },
            { protocol: 'm3u8_native', url: 'https://ok.ru/v360.m3u8', height: 360 },
        ]);

        const streams = await extract('https://ok.ru/videoembed/123');
        const native = streams.filter(s => s.name === 'LACartoons');
        const proxied = streams.filter(s => s.name === 'LACartoons (proxy)');

        assert.deepEqual(native.map(s => s.url), [
            'https://ok.ru/v720a.m3u8',
            'https://ok.ru/v360.m3u8',
        ]);
        assert.deepEqual(proxied.map(s => s.url).length, 2);
    });

    test('incluye embeds de YouTube (url_transparent) sin romper el flujo', async () => {
        const { extract } = buildExtractor([
            { protocol: 'm3u8_native', url: 'https://ok.ru/v720.m3u8', height: 720 },
            { _type: 'url_transparent', url: 'https://youtu.be/2qgxAHW1w78?mockParam=2' },
        ], 'Coraje');

        const streams = await extract('https://ok.ru/videoembed/123');
        const yt = streams.find(s => s.ytId === '2qgxAHW1w78');

        assert.ok(yt, 'debe incluir el stream de YouTube');
        assert.equal(yt.behaviorHints.bingeGroup, 'lacartoons-yt');
        assert.match(yt.title, /Coraje/);
        assert.equal(streams.length, 3); // 1 nativo + 1 YouTube + 1 proxado
    });

    test('reintenta ante un fallo transitorio de ok.ru y luego resuelve', async () => {
        let calls = 0;
        const sleeps = [];
        const warnings = [];
        const extract = createOkRuExtractor({
            ytdlp: {
                getFormatsAsync: async () => {
                    calls++;
                    if (calls === 1) {
                        throw new Error('RemoteDisconnected: Remote end closed connection without response');
                    }
                    return {
                        title: 'Spider-Man',
                        formats: [
                            { protocol: 'm3u8_native', url: 'https://ok.ru/v720.m3u8', height: 720 },
                        ],
                    };
                },
            },
            proxyUrl: (url, kind) => `https://proxy.test/p/${kind}?u=${encodeURIComponent(url)}`,
            headers: okHeaders,
            retryDelayMs: 500,
            sleep: async ms => { sleeps.push(ms); },
            logger: { warn: (...args) => warnings.push(args.join(' ')) },
        });

        const streams = await extract('https://ok.ru/videoembed/3432414513737');

        assert.equal(calls, 2);
        assert.deepEqual(sleeps, [500]);
        assert.equal(warnings.length, 1);
        assert.match(warnings[0], /Fallo transitorio de ok\.ru/);
        assert.equal(streams.filter(s => s.name === 'LACartoons').length, 1);
        assert.equal(streams.filter(s => s.name === 'LACartoons (proxy)').length, 1);
    });

    test('reintenta si la primera respuesta viene sin formatos', async () => {
        let calls = 0;
        const extract = createOkRuExtractor({
            ytdlp: {
                getFormatsAsync: async () => {
                    calls++;
                    if (calls === 1) return { title: 'vacio', formats: [] };
                    return {
                        title: 'Coraje',
                        formats: [
                            { protocol: 'm3u8_native', url: 'https://ok.ru/v480.m3u8', height: 480 },
                        ],
                    };
                },
            },
            proxyUrl: (url, kind) => `https://proxy.test/p/${kind}`,
            headers: okHeaders,
            sleep: async () => {},
            logger: { warn: () => {} },
        });

        const streams = await extract('https://ok.ru/videoembed/123');
        assert.equal(calls, 2);
        assert.equal(streams.length, 2);
    });

    test('no reintenta errores no transitorios y relanza el error original', async () => {
        let calls = 0;
        const sleeps = [];
        const extract = createOkRuExtractor({
            ytdlp: {
                getFormatsAsync: async () => {
                    calls++;
                    throw new Error('Unsupported URL: https://example.com/video');
                },
            },
            proxyUrl: () => 'https://proxy.test',
            headers: okHeaders,
            sleep: async ms => { sleeps.push(ms); },
            logger: { warn: () => {} },
        });

        await assert.rejects(
            () => extract('https://example.com/video'),
            /Unsupported URL/
        );
        assert.equal(calls, 1);
        assert.deepEqual(sleeps, []);
    });

    test('si el fallo transitorio persiste, relanza tras agotar los reintentos', async () => {
        let calls = 0;
        const sleeps = [];
        const extract = createOkRuExtractor({
            ytdlp: {
                getFormatsAsync: async () => {
                    calls++;
                    throw new Error('socket hang up');
                },
            },
            proxyUrl: () => 'https://proxy.test',
            headers: okHeaders,
            retries: 2,
            retryDelayMs: 100,
            sleep: async ms => { sleeps.push(ms); },
            logger: { warn: () => {} },
        });

        await assert.rejects(() => extract('https://ok.ru/videoembed/123'), /socket hang up/);
        assert.equal(calls, 3);
        assert.deepEqual(sleeps, [100, 200]);
    });

    test('isTransientYtDlpError clasifica errores de red y no errores de URL', () => {
        assert.equal(isTransientYtDlpError(new Error('Remote end closed connection without response')), true);
        assert.equal(isTransientYtDlpError('ECONNRESET'), true);
        assert.equal(isTransientYtDlpError(new Error('HTTP 503 Service Unavailable')), true);
        assert.equal(isTransientYtDlpError(new Error('Unsupported URL: https://example.com')), false);
    });
});
