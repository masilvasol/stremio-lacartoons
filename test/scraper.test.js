'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const {
    processCatalogPage,
    parseSeriesDetail,
} = require('../scraper.js');

const opts = {
    baseUrl: 'https://lacartoons.com',
    publicUrl: 'https://addon.example',
};

describe('scraper con node-html-parser', () => {
    test('processCatalogPage extrae series, posters, cadena y links', () => {
        const html = `
            <div class="catalogo">
                <a href="/serie/123">
                    <img src="/img/coraje.jpg">
                    <span class="marcador">Nickelodeon</span>
                    <p class="nombre-serie">Coraje, el perro cobarde</p>
                </a>
                <a href="/serie/456">
                    <img src="https://cdn.example/vaca.jpg">
                    <p class="nombre-serie">La vaca y el pollito</p>
                </a>
                <a href="/serie/123">duplicado</a>
                <a href="/otra-cosa">ignorar</a>
            </div>
        `;

        const metas = processCatalogPage(html, opts);
        assert.equal(metas.length, 2);

        assert.deepEqual(metas[0], {
            id: 'lacart_123',
            type: 'series',
            name: 'Coraje, el perro cobarde',
            poster: 'https://lacartoons.com/img/coraje.jpg',
            genres: ['Nickelodeon'],
            links: [
                {
                    category: 'Cadena',
                    name: 'Nickelodeon',
                    url: 'stremio:///discover/' + encodeURIComponent('https://addon.example/manifest.json') + '/series/lacart_catalogo?genre=Nickelodeon',
                },
                {
                    category: 'Genres',
                    name: 'Nickelodeon',
                    url: 'stremio:///discover/' + encodeURIComponent('https://addon.example/manifest.json') + '/series/lacart_catalogo?genre=Nickelodeon',
                },
            ],
        });

        assert.deepEqual(metas[1], {
            id: 'lacart_456',
            type: 'series',
            name: 'La vaca y el pollito',
            poster: 'https://cdn.example/vaca.jpg',
            genres: undefined,
            links: undefined,
        });
    });

    test('parseSeriesDetail extrae metadatos y episodios por temporada', () => {
        const html = `
            <html><body>
                <h2>Coraje, el perro cobarde</h2>
                <div class="imagen-serie"><img src="/active_storage/poster.png"></div>
                <div class="contenedor-informacion-serie">
                    <div class="informacion-serie-seccion">
                        <p>Idioma: Español Latino</p>
                    </div>
                </div>
                <img class="fondo-serie-seccion" src="/active_storage/fondo.png">
                <span class="marcador">Cartoon Network</span>
                <span class="marcador-año">1999</span>
                <p>Una serie de caricaturas clasicas con descripcion suficientemente larga.</p>
                <h3 class="subtitulo-linea">Series recomendadas</h3>
                <div class="series-recomendadas">
                    <a href="/serie/456"><p class="nombre-serie">La vaca y el pollito</p></a>
                </div>
                <h4>Temporada 1</h4>
                <a href="/capitulo/c1">Episodio uno</a>
                <a href="https://lacartoons.com/capitulo/c2">Episodio dos</a>
                <h4>Temporada 2</h4>
                <a href="/capitulo/c3">Episodio tres</a>
            </body></html>
        `;

        const detail = parseSeriesDetail(html, '123', opts);

        assert.equal(detail.name, 'Coraje, el perro cobarde');
        assert.equal(detail.poster, 'https://lacartoons.com/active_storage/poster.png');
        assert.equal(detail.background, 'https://lacartoons.com/active_storage/fondo.png');
        assert.equal(detail.language, 'Español Latino');
        assert.equal(detail.baseYear, 1999);
        assert.equal(detail.description, 'Una serie de caricaturas clasicas con descripcion suficientemente larga.');
        assert.deepEqual(detail.genres, ['Cartoon Network']);

        assert.equal(detail.links.length, 3);
        assert.deepEqual(detail.links[0], {
            category: 'Series recomendadas',
            name: 'La vaca y el pollito',
            url: 'stremio:///detail/series/lacart_456',
        });
        assert.equal(detail.links[1].category, 'Cadena');
        assert.equal(detail.links[2].category, 'Genres');

        assert.deepEqual(detail.episodes, [
            { season: 1, episode: 1, title: 'Episodio uno', epPath: '/capitulo/c1' },
            { season: 1, episode: 2, title: 'Episodio dos', epPath: '/capitulo/c2' },
            { season: 2, episode: 1, title: 'Episodio tres', epPath: '/capitulo/c3' },
        ]);
    });

    test('parseSeriesDetail tolera HTML vacio con valores por defecto', () => {
        const detail = parseSeriesDetail('<html></html>', '999', opts);
        assert.equal(detail.name, 'Serie 999');
        assert.equal(detail.poster, '');
        assert.equal(detail.baseYear, 2000);
        assert.deepEqual(detail.episodes, []);
        assert.equal(detail.description, '');
    });
});
