'use strict';

/**
 * Extractor nativo para cubeembed.rpmvid.com y su reproductor actual
 * (turboembed.com / turbovio.com).
 *
 * Flujo:
 * 1. cubeembed.rpmvid.com/api/public/resolve?file1={id}&host={host}
 *    devuelve una URL de turboembed.com.
 * 2. turboembed cifra el slug con AES-128-CBC y lo pide a
 *    /api/stream/tracking?c=...&transport=body.
 * 3. La respuesta trae el header x-tracking, que se descifra para obtener
 *    stream.hls / stream.hls_alt.
 */

const axios = require('axios');
const crypto = require('crypto');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36';
const CUBE_BASE = 'https://cubeembed.rpmvid.com';
const TURBO_BASE = 'https://turboembed.com';
const TURBO_CONFIG_TTL = 60 * 60 * 1000;

let turboConfigCache = null;

class UpstreamNotFoundError extends Error {
    constructor(message) {
        super(message);
        this.name = 'UpstreamNotFoundError';
        this.code = 'UPSTREAM_NOT_FOUND';
        this.status = 404;
    }
}

function isCubeEmbedUrl(input) {
    try {
        const host = new URL(input).hostname;
        return /(^|\.)rpmvid\.com$/i.test(host) || /cubeembed/i.test(host);
    } catch {
        return false;
    }
}

function extractCubeId(iframeSrc) {
    try {
        const url = new URL(iframeSrc);
        if (!/(^|\.)rpmvid\.com$/i.test(url.hostname) && !/cubeembed/i.test(url.hostname)) return null;
        let id = url.searchParams.get('id');
        if (!id) id = (url.hash || '').replace(/^#/, '');
        if (id && id.includes('&')) id = id.split('&')[0];
        return id && id.length > 1 ? id : null;
    } catch {
        if (typeof iframeSrc === 'string' && iframeSrc.includes('#')) {
            let id = iframeSrc.split('#')[1] || '';
            if (id.includes('&')) id = id.split('&')[0];
            return id.length > 1 ? id : null;
        }
        return null;
    }
}

function isTurboUrl(input) {
    try {
        const host = new URL(input).hostname;
        return /(^|\.)turboembed\.com$/i.test(host) || /(^|\.)turbovio\.com$/i.test(host);
    } catch {
        return false;
    }
}

function extractTurboSlug(input) {
    try {
        const url = new URL(input);
        const parts = url.pathname.split('/').filter(Boolean);
        return parts.length ? parts[parts.length - 1] : null;
    } catch {
        return null;
    }
}

function parseTurboConfig(js) {
    const readArray = name => {
        const match = String(js).match(new RegExp(`${name}\\s*=\\s*(\\[[^\\]]+\\])`));
        if (!match) throw new Error(`turboembed: no se encontro ${name} en el JS`);
        let arr;
        try {
            arr = JSON.parse(match[1]);
        } catch {
            throw new Error(`turboembed: ${name} no es un array JSON valido`);
        }
        if (!Array.isArray(arr) || !arr.length || !arr.every(x => typeof x === 'string')) {
            throw new Error(`turboembed: ${name} tiene formato invalido`);
        }
        return arr;
    };
    return {
        keyChars: readArray('keyChars'),
        saltChars: readArray('saltChars'),
    };
}

function codePointsHex(chars) {
    return chars.map(c => c.codePointAt(0).toString(16)).join('');
}

function buildCipher(hostname, config, now = Date.now()) {
    const day = Math.floor(now / 86400000).toString(16);
    const keyHex = (codePointsHex(config.keyChars) + day).slice(0, 32).padEnd(32, '0');
    const hostHex = Buffer.from(hostname, 'utf8').toString('hex');
    const ivHex = (codePointsHex(config.saltChars) + hostHex).slice(0, 32).padEnd(32, '0');
    const key = Buffer.from(keyHex, 'hex');
    const iv = Buffer.from(ivHex, 'hex');
    if (key.length !== 16 || iv.length !== 16) {
        throw new Error('turboembed: clave o IV con longitud invalida');
    }
    return { key, iv };
}

function encryptSlug(slug, hostname, config, now = Date.now()) {
    const { key, iv } = buildCipher(hostname, config, now);
    const cipher = crypto.createCipheriv('aes-128-cbc', key, iv);
    return Buffer.concat([
        cipher.update(String(slug), 'utf8'),
        cipher.final(),
    ]).toString('hex');
}

function decryptTracking(hex, hostname, config, now = Date.now()) {
    if (!hex || !/^[0-9a-f]+$/i.test(String(hex))) {
        throw new Error('turboembed: x-tracking no es hexadecimal');
    }
    const { key, iv } = buildCipher(hostname, config, now);
    const decipher = crypto.createDecipheriv('aes-128-cbc', key, iv);
    const plain = Buffer.concat([
        decipher.update(Buffer.from(String(hex), 'hex')),
        decipher.final(),
    ]).toString('utf8');
    try {
        return JSON.parse(plain);
    } catch {
        throw new Error('turboembed: x-tracking descifrado no es JSON valido');
    }
}

async function loadTurboConfig(forceRefresh = false) {
    if (!forceRefresh && turboConfigCache && turboConfigCache.expires > Date.now()) {
        return turboConfigCache.config;
    }

    const page = await axios.get(`${TURBO_BASE}/`, {
        headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml' },
        responseType: 'text',
        timeout: 20000,
        validateStatus: () => true,
    });
    if (page.status >= 400) {
        throw new Error(`turboembed: HTTP ${page.status} al cargar la pagina`);
    }

    const assetMatch = String(page.data).match(/src=["'](\/assets\/[^"']+\.js)["']/i);
    if (!assetMatch) throw new Error('turboembed: no se encontro el JS del reproductor');
    const scriptUrl = new URL(assetMatch[1], TURBO_BASE).href;

    const js = await axios.get(scriptUrl, {
        headers: { 'User-Agent': UA, Referer: `${TURBO_BASE}/` },
        responseType: 'text',
        timeout: 20000,
        validateStatus: () => true,
    });
    if (js.status >= 400) {
        throw new Error(`turboembed: HTTP ${js.status} al cargar el JS`);
    }

    const config = parseTurboConfig(js.data);
    turboConfigCache = { config, expires: Date.now() + TURBO_CONFIG_TTL };
    return config;
}

function streamHeaders() {
    return {
        Referer: `${TURBO_BASE}/`,
        Origin: TURBO_BASE,
        'User-Agent': UA,
    };
}

async function probeHls(url, headers) {
    try {
        const res = await axios.get(url, {
            headers,
            responseType: 'text',
            timeout: 15000,
            maxRedirects: 5,
            validateStatus: () => true,
        });
        return res.status < 400 && /#EXTM3U/i.test(String(res.data));
    } catch {
        return false;
    }
}

async function resolveTurbo(turboUrl) {
    const parsed = new URL(turboUrl);
    const slug = extractTurboSlug(turboUrl);
    if (!slug) throw new Error('turboembed: URL sin slug de video');

    const hostname = parsed.hostname;
    const origin = `https://${hostname}`;
    const headers = {
        'User-Agent': UA,
        Referer: turboUrl,
        Origin: origin,
        Accept: '*/*',
    };

    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const config = await loadTurboConfig(attempt > 0);
            const encrypted = encryptSlug(slug, hostname, config);
            const url = `${origin}/api/stream/tracking?c=${encodeURIComponent(encrypted)}&transport=body`;
            const res = await axios.get(url, {
                headers,
                responseType: 'text',
                timeout: 20000,
                validateStatus: () => true,
            });

            let tracking = res.headers['x-tracking'];
            if (!tracking && res.data) {
                try {
                    const body = JSON.parse(res.data);
                    tracking = body.tracking || body.data?.tracking;
                } catch { /* respuesta vacia o no JSON */ }
            }
            if (res.status >= 400 || !tracking) {
                throw new Error(`turboembed: respuesta ${res.status} sin x-tracking`);
            }

            const payload = decryptTracking(tracking, hostname, config);
            const stream = payload.stream || {};
            const candidates = [stream.hls, stream.hls_alt]
                .filter((v, i, arr) => typeof v === 'string' && v && arr.indexOf(v) === i);

            if (!candidates.length) throw new Error('turboembed: la respuesta no trae stream.hls');

            const responseHeaders = streamHeaders();
            for (const candidate of candidates) {
                if (await probeHls(candidate, responseHeaders)) {
                    return {
                        url: candidate,
                        kind: 'm3u8',
                        title: 'HD',
                        headers: responseHeaders,
                    };
                }
            }
            throw new Error('turboembed: ningun master HLS respondio correctamente');
        } catch (e) {
            lastError = e;
            // Si el JS cambio de hash/clave, el segundo intento recarga la configuracion.
        }
    }

    throw lastError || new Error('turboembed: no se pudo resolver el video');
}

async function resolveCubeEmbed(id, iframeSrc) {
    if (!id) throw new Error('cubeembed: falta el id del video');

    let origin = CUBE_BASE;
    let host = 'cubeembed.rpmvid.com';
    if (iframeSrc) {
        try {
            const u = new URL(iframeSrc);
            host = u.hostname;
            origin = `https://${host}`;
        } catch { /* usar valores por defecto */ }
    }

    const url = `${origin}/api/public/resolve?file1=${encodeURIComponent(id)}&host=${encodeURIComponent(host)}`;
    const res = await axios.get(url, {
        headers: {
            'User-Agent': UA,
            Referer: `${origin}/`,
            Origin: origin,
            Accept: 'application/json',
        },
        responseType: 'json',
        timeout: 20000,
        validateStatus: () => true,
    });

    const body = res.data && typeof res.data === 'object' ? res.data : {};
    if (res.status === 404 || body.error === 'not found') {
        throw new UpstreamNotFoundError(`cubeembed: video ${id} no disponible en origen`);
    }
    if (res.status >= 400 || !body.ok || !body.url) {
        throw new Error(`cubeembed: resolve fallo (HTTP ${res.status}${body.error ? `, ${body.error}` : ''})`);
    }
    if (!isTurboUrl(body.url)) {
        throw new Error('cubeembed: el resolvedor devolvio un host no soportado');
    }

    return resolveTurbo(body.url);
}

async function resolveFromUrl(iframeSrc) {
    if (isTurboUrl(iframeSrc)) return resolveTurbo(iframeSrc);
    if (!isCubeEmbedUrl(iframeSrc)) return null;
    const id = extractCubeId(iframeSrc);
    if (!id) throw new Error('cubeembed: no se encontro el id en el iframe');
    return resolveCubeEmbed(id, iframeSrc);
}

module.exports = {
    CUBE_BASE,
    TURBO_BASE,
    UpstreamNotFoundError,
    isCubeEmbedUrl,
    isTurboUrl,
    extractCubeId,
    extractTurboSlug,
    parseTurboConfig,
    encryptSlug,
    decryptTracking,
    resolveCubeEmbed,
    resolveTurbo,
    resolveFromUrl,
};
