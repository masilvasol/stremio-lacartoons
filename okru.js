'use strict';

const { extractYouTubeStreams } = require('./utils.js');

/**
 * Errores transitorios tipicos de ok.ru / yt-dlp que merece la pena reintentar
 * antes de caer al fallback de Playwright.
 */
function isTransientYtDlpError(err) {
    const message = String(err && err.message ? err.message : err || '');
    return /RemoteDisconnected|Remote end closed connection|Connection aborted|ECONNRESET|ETIMEDOUT|ECONNABORTED|EAI_AGAIN|ENOTFOUND|socket hang up|timed out|timeout|temporar|HTTP 5\d\d|502|503|504/i.test(message);
}

/**
 * Crea el extractor de streams de ok.ru a partir de las dependencias del addon.
 *
 * Se separa en una fabrica para poder probar la logica sin levantar el servidor
 * ni invocar yt-dlp realmente.
 */
function createOkRuExtractor({
    ytdlp,
    proxyUrl,
    headers = {},
    retries = 1,
    retryDelayMs = 1000,
    sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
    logger = console,
}) {
    const okHeaders = { ...headers };

    return async function extractOkRuStreams(iframeSrc) {
        let info = null;
        let lastError = null;
        for (let attempt = 0; attempt <= retries; attempt++) {
            try {
                const result = await ytdlp.getFormatsAsync(iframeSrc);
                if (result && Array.isArray(result.formats) && result.formats.length > 0) {
                    info = result;
                    break;
                }
                lastError = new Error('yt-dlp no devolvio formatos para el video');
            } catch (err) {
                lastError = err;
                if (!isTransientYtDlpError(err)) throw err;
            }

            if (attempt < retries) {
                logger.warn(`[YT-DLP WARN] Fallo transitorio de ok.ru (${lastError.message}); reintentando (${attempt + 2}/${retries + 1})...`);
                await sleep(retryDelayMs * (attempt + 1));
            }
        }

        if (!info) throw lastError || new Error('yt-dlp no devolvio formatos para el video');
        const formats = info.formats || [];
        const withOkHeaders = f => ({ ...(f.http_headers || {}), ...okHeaders });
        const seen = new Set();

        const hlsFormats = formats
            .filter(f => f.protocol === 'm3u8_native' && f.url && f.height)
            .sort((a, b) => (b.height || 0) - (a.height || 0));

        const native = hlsFormats
            .filter(f => {
                if (f.height > 720 || seen.has(`${f.height}n`)) return false;
                seen.add(`${f.height}n`);
                return true;
            })
            .map(f => ({
                name: 'LACartoons',
                title: `${f.height}p\n${info.title || ""}`,
                url: f.url,
                behaviorHints: {
                    bingeGroup: 'lacartoons-okru-dir',
                    notWebReady: true,
                    proxyHeaders: {
                        request: withOkHeaders(f)
                    },
                    videoSize: f.filesize
                }
            }));

        // Embeds de YouTube dentro de ok.ru (formatos url_transparent).
        const youtube = formats
            .filter(f => f._type === 'url_transparent' && f.url)
            .flatMap(f => extractYouTubeStreams(f.url).map(stream => ({
                ...stream,
                title: `${stream.title}${info.title ? `\n${info.title}` : ''}`,
            })));

        seen.clear();

        const proxied = hlsFormats
            .filter(f => {
                if (f.height > 720 || seen.has(f.height)) return false;
                seen.add(f.height);
                return true;
            })
            .map(f => {
                const streamHeaders = withOkHeaders(f);
                return {
                    name: 'LACartoons (proxy)',
                    title: `${f.height}p\n${info.title || ""}`,
                    // Servimos la lista de reproduccion via nuestro proxy: reescribe
                    // los segmentos y añade las cabeceras de ok.ru + CORS, de modo que
                    // el stream sea reproducible en cualquier cliente, incluida la web.
                    url: proxyUrl(f.url, 'm3u8', streamHeaders),
                    behaviorHints: {
                        bingeGroup: 'lacartoons-hls',
                    }
                };
            });

        if (!native.length && !youtube.length && !proxied.length) {
            logger.warn('[YT-DLP WARN] Sin streams HLS/YouTube utilizables para', iframeSrc);
        }

        return native.concat(youtube, proxied);
    };
}

module.exports = { createOkRuExtractor, isTransientYtDlpError };
