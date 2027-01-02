'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { mock } = require('node:test');
const axios = require('axios');
const {
    extractCode,
    parseSoPlay,
    computeKey,
    resolveEmbedOrigin,
} = require('../embedorigin.js');

describe('embedorigin helpers', () => {
    test('extractCode acepta URLs de embed validas y rechaza otros hosts', () => {
        assert.equal(extractCode('https://embedorigin.cc/e/9vrpj8o4ziru'), '9vrpj8o4ziru');
        assert.equal(extractCode('https://embedorigin.cc/e/9vrpj8o4ziru/'), '9vrpj8o4ziru');
        assert.equal(extractCode('https://www.embedorigin.cc/e/abc_123-X'), 'abc_123-X');
        assert.equal(extractCode('https://evil.example/e/abc'), null);
        assert.equal(extractCode('https://embedorigin.cc/watch/abc'), null);
        assert.equal(extractCode(''), null);
    });

    test('parseSoPlay extrae el JSON del script', () => {
        const html = '<div><script type="application/json" id="so-play">{"data":{"hls":"https://cdn/master.m3u8"}}</script></div>';
        assert.deepEqual(parseSoPlay(html), { data: { hls: 'https://cdn/master.m3u8' } });
        assert.throws(() => parseSoPlay('<html></html>'), /so-play/);
        assert.throws(() => parseSoPlay('<script id="so-play">no-json</script>'), /JSON/);
    });

    test('computeKey ejecuta f aislado y valida el resultado', () => {
        assert.equal(computeKey('abc', 'return "k" + t.length'), 'k3');
        assert.equal(
            computeKey('abc', 'var u = 0; for (var i = 0; i < t.length; i++) u = (u + t.charCodeAt(i)) >>> 0; return u.toString(36)'),
            '86'
        );
        assert.throws(() => computeKey('abc', 'return "con espacio"'), /formato invalido/);
        assert.throws(() => computeKey('abc', 'throw new Error("x")'), /x/);
        assert.throws(() => computeKey('', 'return "abc"'), /faltan datos/);
    });
});

describe('resolveEmbedOrigin', () => {
    test('calcula k, envia el beat y obtiene el HLS final', async () => {
        const seen = [];
        const getMock = mock.method(axios, 'get', async (url, options) => {
            seen.push({ url, options });
            const parsed = new URL(url);
            if (parsed.searchParams.has('ad')) {
                assert.equal(parsed.searchParams.get('ad'), 'token-ad');
                assert.equal(parsed.searchParams.get('k'), 'k8');
                return {
                    status: 200,
                    data: `<script id="so-play">${JSON.stringify({
                        data: { hls: 'https://cdn.example/master.m3u8', title: 'HD', ad: '', mp4: '' },
                    })}</script>`,
                };
            }
            return {
                status: 200,
                data: `<script id="so-play">${JSON.stringify({
                    data: {
                        ad: 'token-ad',
                        f: 'return "k" + t.length',
                        hls: '',
                        mp4: '',
                        view: 'view-1',
                    },
                })}</script>`,
            };
        });
        let beatBody = null;
        const postMock = mock.method(axios, 'post', async (url, body) => {
            assert.match(url, /\/app\/v1\/play\/9vrpj8o4ziru\/beat$/);
            beatBody = body;
            return { status: 204 };
        });

        try {
            const result = await resolveEmbedOrigin('https://embedorigin.cc/e/9vrpj8o4ziru');
            assert.equal(result.url, 'https://cdn.example/master.m3u8');
            assert.equal(result.kind, 'm3u8');
            assert.equal(result.title, 'HD');
            assert.equal(result.headers.Referer, 'https://embedorigin.cc/');
            assert.equal(seen.length, 2);
            assert.equal(beatBody.view, 'view-1');
            assert.equal(beatBody.adblock, false);
        } finally {
            getMock.mock.restore();
            postMock.mock.restore();
        }
    });

    test('lanza error claro si nunca aparece HLS/MP4', async () => {
        const getMock = mock.method(axios, 'get', async () => ({
            status: 200,
            data: `<script id="so-play">${JSON.stringify({ data: { hls: '', mp4: '', ad: 'x', f: 'return "k"' }, error: 'sin video' })}</script>`,
        }));
        const postMock = mock.method(axios, 'post', async () => ({ status: 204 }));

        try {
            await assert.rejects(
                () => resolveEmbedOrigin('https://embedorigin.cc/e/9vrpj8o4ziru'),
                /no se obtuvo HLS\/MP4/
            );
        } finally {
            getMock.mock.restore();
            postMock.mock.restore();
        }
    });
});
