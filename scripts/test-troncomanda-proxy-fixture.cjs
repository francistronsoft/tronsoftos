const http = require('node:http');
const assert = require('node:assert/strict');

if (process.argv[2] === 'check') {
  (async () => {
    const base = 'http://proxy';
    const html = await fetch(base + '/retaguarda/');
    assert.equal(html.status, 200);
    assert.equal(html.headers.get('cache-control'), 'no-store');
    const body = await html.text();
    assert.ok(body.includes('/_next/static/chunks/retaguarda.js'));
    const cases = [
      ['/_next/static/chunks/retaguarda.js', 'retaguarda-js'],
      ['/_next/static/css/retaguarda.css', 'retaguarda-css'],
      ['/_next/image?url=%2Ftest.png&w=64&q=75', '8010:/_next/image?url=%2Ftest.png&w=64&q=75'],
      ['/retaguarda/echo?source=proxy', '8010:/echo?source=proxy'],
      ['/gerente/_next/static/gerente.js', 'gerente-js'],
      ['/kds/assets/kds.js', 'kds-js'],
      ['/qr/qr.js', 'qr-js'],
      ['/cardapio/cardapio.js', 'cardapio-js'],
      ['/bi/_next/static/bi.js', 'bi-js'],
      ['/api/printers/?limit=2', '9000:/printers/?limit=2'],
      ['/tsretaguarda-api/docs', '9000:/docs'],
      ['/tsgerente-api/docs', '9002:/docs'],
    ];
    for (const [path, expected] of cases) {
      const response = await fetch(base + path);
      assert.equal(response.status, 200, path);
      assert.equal(await response.text(), expected, path);
    }
    const staticResponse = await fetch(base + '/_next/static/chunks/retaguarda.js');
    assert.ok(staticResponse.headers.get('cache-control').includes('immutable'));
    for (const path of ['/retaguarda', '/qr', '/kds', '/cardapio']) {
      const response = await fetch(base + path, { redirect: 'manual' });
      assert.equal(response.status, 301, path);
      assert.ok(response.headers.get('location').endsWith(path + '/'));
    }
    for (const path of ['/gerente/', '/kds/', '/qr/', '/cardapio/', '/bi', '/health']) {
      assert.equal((await fetch(base + path)).status, 200, path);
    }
    console.log('PASS real Nginx: Retaguarda HTML/assets/cache, other app prefixes, APIs, queries and redirects');
  })().catch(error => { console.error(error); process.exitCode = 1; });
} else {
  const html = (prefix, name) => `<html><script src="${prefix}/${name}.js"></script></html>`;
  for (const port of [80, 8010, 8011, 8012, 8013, 8089, 9000, 9002]) {
    http.createServer((req, res) => {
      const path = req.url.split('?')[0];
      const assets = {
        '80:/qr.js': 'qr-js', '8089:/cardapio.js': 'cardapio-js',
        '8010:/_next/static/chunks/retaguarda.js': 'retaguarda-js',
        '8010:/_next/static/css/retaguarda.css': 'retaguarda-css',
        '8011:/gerente/_next/static/gerente.js': 'gerente-js',
        '8012:/kds/assets/kds.js': 'kds-js', '8013:/bi/_next/static/bi.js': 'bi-js',
      };
      if (assets[`${port}:${path}`]) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        return res.end(assets[`${port}:${path}`]);
      }
      if (port === 8010 && path === '/') {
        res.setHeader('Content-Type', 'text/html');
        res.setHeader('Cache-Control', 's-maxage=31536000');
        return res.end('<html><script src="/_next/static/chunks/retaguarda.js"></script><link href="/_next/static/css/retaguarda.css" rel="stylesheet"></html>');
      }
      if (port === 8010 && ['/_next/image', '/echo'].includes(path)) return res.end(`${port}:${req.url}`);
      if (port === 9000 || port === 9002) return res.end(`${port}:${req.url}`);
      if (port === 80 && path === '/') return res.end(html('/qr', 'qr'));
      if (port === 8089 && path === '/') return res.end(html('/cardapio', 'cardapio'));
      if (port === 8011 && ['/gerente', '/gerente/'].includes(path)) return res.end(html('/gerente/_next/static', 'gerente'));
      if (port === 8012 && ['/kds', '/kds/'].includes(path)) return res.end(html('/kds/assets', 'kds'));
      if (port === 8013 && ['/bi', '/bi/'].includes(path)) return res.end(html('/bi/_next/static', 'bi'));
      res.statusCode = 404; res.end('fixture not found');
    }).listen(port, '0.0.0.0');
  }
}
