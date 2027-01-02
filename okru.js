'use strict';

const { extractYouTubeStreams } = require('./utils.js');

/**
 * Crea el extractor de streams de ok.ru a partir de las dependencias del addon.
 *
 * Se separa en una fabrica para poder probar la logica sin levantar el servidor
 * ni invocar yt-dlp realmente.
 */
function createOkRuExtractor({ ytdlp, proxyUrl, headers = {} }) {
    const okHeaders = { ...headers };

    return async function extractOkRuStreams(iframeSrc) {
        const info = await ytdlp.getFormatsAsync(iframeSrc);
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

        return native.concat(youtube, proxied);
    };
}

module.exports = { createOkRuExtractor };
