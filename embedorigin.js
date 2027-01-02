'use strict';

/**
 * Extractor nativo para embedorigin.cc.
 *
 * Flujo actual del reproductor:
 * 1. GET /e/{code} devuelve un JSON dentro de <script id="so-play">.
 * 2. Si el JSON trae `ad` y `f`, se calcula `k = f(ad)`.
 * 3. Se registra la vista con POST /app/v1/play/{code}/beat.
 * 4. GET /e/{code}?ad=...&k=... devuelve la URL HLS/MP4 final.
 */

const axios = require('axios');
const vm = require('vm');

const BASE = 'https://embedorigin.cc';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36';
const STREAM_HEADERS = {
    Referer: `${BASE}/`,
    Origin: BASE,
    'User-Agent': UA,
};

function extractCode(input) {
    if (!input) return null;
    try {
        const url = new URL(input);
        if (!/(^|\.)embedorigin\.cc$/i.test(url.hostname)) return null;
        const match = url.pathname.match(/\/e\/([A-Za-z0-9_-]+)\/?$/);
        return match ? match[1] : null;
    } catch {
        return null;
    }
}

function parseSoPlay(html) {
    const match = String(html || '').match(/<script[^>]*\bid=["']so-play["'][^>]*>([\s\S]*?)<\/script>/i);
    if (!match) throw new Error('embedorigin: no se encontro el bloque so-play');
    try {
        return JSON.parse(match[1]);
    } catch (e) {
        throw new Error(`embedorigin: so-play no es JSON valido (${e.message})`);
    }
}

function computeKey(input, f) {
    if (typeof input !== 'string' || !input || typeof f !== 'string' || !f.trim()) {
        throw new Error('embedorigin: faltan datos para calcular k');
    }

    // El codigo f viene del propio embed. Se ejecuta aislado, sin acceso a
    // require/process, con limite de tiempo y sin generacion dinamica de codigo.
    const context = vm.createContext(Object.create(null), {
        codeGeneration: { strings: false, wasm: false },
    });
    const script = new vm.Script(
        `(function(t){${f}})(${JSON.stringify(input)})`,
        { filename: 'embedorigin-f.js' }
    );
    const result = script.runInContext(context, { timeout: 250 });
    const key = String(result);
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(key)) {
        throw new Error('embedorigin: k calculado con formato invalido');
    }
    return key;
}

async function fetchPage(code, params, referer) {
    const url = new URL(`${BASE}/e/${encodeURIComponent(code)}`);
    if (params) {
        for (const [key, value] of params.entries()) url.searchParams.set(key, value);
    }
    const res = await axios.get(url.href, {
        headers: {
            'User-Agent': UA,
            Referer: referer || `${BASE}/e/${code}`,
            Origin: BASE,
            Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
        },
        responseType: 'text',
        timeout: 20000,
        validateStatus: () => true,
    });
    if (res.status >= 400) {
        throw new Error(`embedorigin: HTTP ${res.status} al pedir ${url.pathname}`);
    }
    return parseSoPlay(res.data);
}

async function sendBeat(code, view) {
    if (!view) return;
    try {
        await axios.post(`${BASE}/app/v1/play/${encodeURIComponent(code)}/beat`, {
            session: `lac-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
            watched_sec: 0,
            adblock: false,
            ref: `${BASE}/e/${code}`,
            pos: 0,
            len: 0,
            view,
        }, {
            headers: {
                'User-Agent': UA,
                Referer: `${BASE}/e/${code}`,
                Origin: BASE,
                'Content-Type': 'application/json',
            },
            timeout: 15000,
            validateStatus: () => true,
        });
    } catch {
        // La peticion de la pagina con ad/k puede funcionar igualmente.
    }
}

function resultFromData(data) {
    const hls = typeof data.hls === 'string' ? data.hls.trim() : '';
    const mp4 = typeof data.mp4 === 'string' ? data.mp4.trim() : '';
    const url = hls || mp4;
    if (!url) return null;
    return {
        url,
        kind: hls ? 'm3u8' : 'mp4',
        title: data.title || 'HD',
        headers: { ...STREAM_HEADERS },
    };
}

function buildUnlockParams(data) {
    const params = new URLSearchParams();
    let token = '';

    if (data.ad) {
        token = data.ad;
        params.set('ad', data.ad);
    } else if (data.rn) {
        token = data.rn;
        params.set('rn', data.rn);
    } else if (data.fb) {
        token = data.fb;
        params.set('fb', data.fb);
        if (data.frozen) params.set('frozen', '1');
    }

    if (!token) return null;
    if (data.f) params.set('k', computeKey(token, data.f));
    return params;
}

async function resolveEmbedOrigin(iframeSrc) {
    const code = extractCode(iframeSrc);
    if (!code) throw new Error('embedorigin: URL de embed invalida');

    const referer = `${BASE}/e/${code}`;
    let payload = await fetchPage(code, null, referer);
    let data = payload && payload.data ? payload.data : {};

    let lastError = payload && payload.error ? String(payload.error) : '';
    for (let attempt = 0; attempt < 3; attempt++) {
        const direct = resultFromData(data);
        if (direct) return direct;

        const params = buildUnlockParams(data);
        if (!params) break;

        await sendBeat(code, data.view);
        payload = await fetchPage(code, params, referer);
        const next = payload && payload.data ? payload.data : {};
        lastError = payload && payload.error ? String(payload.error) : lastError;

        const unlocked = resultFromData(next);
        if (unlocked) return unlocked;

        // Si el servidor devolvio un nuevo token (por ejemplo fb tras ad),
        // se intenta una vez mas con ese token.
        if (!next.ad && !next.rn && !next.fb) break;
        data = next;
    }

    throw new Error(`embedorigin: no se obtuvo HLS/MP4${lastError ? ` (${lastError})` : ''}`);
}

module.exports = {
    BASE,
    extractCode,
    parseSoPlay,
    computeKey,
    resolveEmbedOrigin,
};
