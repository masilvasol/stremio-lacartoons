'use strict';

/**
 * Funciones puras de scraping de lacartoons.com.
 * Usan node-html-parser (sin cheerio) y reciben las URLs base como opciones
 * para poder probarlas con HTML de ejemplo sin levantar el servidor.
 */

const { parse: parseHTML } = require('node-html-parser');

function processCatalogPage(html, { baseUrl, publicUrl }, seenIds = new Set()) {
    const metas = [];
    const root = parseHTML(html);

    for (const el of root.querySelectorAll('a[href]')) {
        const href = el.getAttribute('href') || '';
        const match = href.match(/\/serie\/(\d+)$/);
        if (!match) continue;

        const numId = match[1];
        if (seenIds.has(numId)) continue;
        seenIds.add(numId);

        const img = el.querySelector('img');
        let poster = img ? (img.getAttribute('src') || '') : '';
        if (poster && !poster.startsWith('http')) poster = `${baseUrl}${poster}`;

        const marker = el.querySelector('span.marcador');
        const network = marker ? marker.text.trim() : '';
        let genres, links;
        if (network) {
            genres = [network];
            const networkCat = `stremio:///discover/${encodeURIComponent(`${publicUrl}/manifest.json`)}/series/lacart_catalogo?genre=${encodeURIComponent(network)}`;
            links = [
                { category: "Cadena", name: network, url: networkCat },
                { category: "Genres", name: network, url: networkCat }
            ];
        }

        const nameEl = el.querySelector('p.nombre-serie');
        const name = (nameEl ? nameEl.text.trim() : '') || ('Serie ' + numId);
        if (!name) continue;

        metas.push({
            id: 'lacart_' + numId,
            type: 'series',
            name,
            poster: poster || undefined,
            genres: genres || undefined,
            links: links || undefined,
        });
    }
    return metas;
}

function extractEpisodesFromPage(root) {
    const episodes = [];
    const epPerSeason = {};
    let currentSeason = 1;

    // Recorremos en orden DOM: h4 (temporada) y los enlaces de capitulos.
    for (const el of root.querySelectorAll('h4, a[href*="/capitulo/"]')) {
        if (el.rawTagName === 'h4') {
            const text = el.text.trim();
            const m = text.match(/[Tt]emporada\s+(\d+)/);
            if (m) currentSeason = parseInt(m[1]);
            continue;
        }

        const href = el.getAttribute('href') || '';
        if (!href.includes('/capitulo/')) continue;

        epPerSeason[currentSeason] = (epPerSeason[currentSeason] || 0) + 1;

        // epPath normalizado (relativo), funciona con href absoluto o relativo
        const epPath = href.startsWith('/') ? href : ('/' + href.split('/').slice(3).join('/'));

        episodes.push({
            season: currentSeason,
            episode: epPerSeason[currentSeason],
            title: el.text.trim() || ('Episodio ' + epPerSeason[currentSeason]),
            epPath,
        });
    }

    return episodes;
}

function parseSeriesDetail(html, numId, { baseUrl, publicUrl }) {
    const root = parseHTML(html);

    const nameEl = root.querySelector('h2');
    const name = (nameEl ? nameEl.text.trim() : '') || ('Serie ' + numId);

    let poster = '';
    for (const el of root.querySelectorAll('.imagen-serie > img')) {
        const src = el.getAttribute('src') || '';
        if (!src.includes('active_storage')) continue;
        poster = src.startsWith('http') ? src : `${baseUrl}${src}`;
        break;
    }

    const languageEl = root.querySelectorAll('.contenedor-informacion-serie > .informacion-serie-seccion > p')
        .find(el => el.text.includes('Idioma:'));
    const language = languageEl
        ? languageEl.text.replace("Idioma:", "").trim()
        : '';

    let background = '';
    for (const el of root.querySelectorAll('img.fondo-serie-seccion')) {
        const src = el.getAttribute('src') || '';
        if (!src.includes('active_storage')) continue;
        background = src.startsWith('http') ? src : `${baseUrl}${src}`;
        break;
    }

    const links = [];
    let genres;
    const categoryEl = root.querySelectorAll('h3.subtitulo-linea')
        .find(el => el.text.includes('ecomend'));
    const recommendCategory = categoryEl ? categoryEl.text.trim() : '';
    for (const el of root.querySelectorAll('div.series-recomendadas')) {
        const linkEl = el.querySelector('a');
        const href = linkEl ? (linkEl.getAttribute('href') || '') : '';
        const match = href.match(/\/serie\/(\d+)$/);
        if (!match) continue;
        const numRel = match[1];
        const relNameEl = el.querySelector('p.nombre-serie');
        links.push({
            category: recommendCategory || 'Series recomendadas',
            name: (relNameEl ? relNameEl.text.trim() : '') || ('Serie ' + numRel),
            url: `stremio:///detail/series/lacart_${numRel}`
        });
    }

    const markerEl = root.querySelector('span.marcador');
    const network = markerEl ? markerEl.text.trim() : '';
    if (network) {
        genres = [network];
        const networkCat = `stremio:///discover/${encodeURIComponent(`${publicUrl}/manifest.json`)}/series/lacart_catalogo?genre=${encodeURIComponent(network)}`;
        links.push(
            { category: "Cadena", name: network, url: networkCat },
            { category: "Genres", name: network, url: networkCat }
        );
    }

    const description = root.querySelectorAll('p')
        .map(el => el.text.trim())
        .find(t => t.length > 30) || '';

    // Año de la serie, usado para fabricar fechas "released" validas
    // (Stremio exige ISO 8601 en cada video, aunque no sea la fecha real de emision)
    const yearEl = root.querySelector('span[class*="marcador-a"]');
    const baseYear = parseInt(yearEl ? yearEl.text.trim() : '') || 2000;

    const episodes = extractEpisodesFromPage(root);

    return { name, poster, background, description, baseYear, episodes, genres, links, language };
}

module.exports = {
    processCatalogPage,
    extractEpisodesFromPage,
    parseSeriesDetail,
};
