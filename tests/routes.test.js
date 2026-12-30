'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const cases = [
  { base: '/blog', scoped: false },
  { base: '/blog', scoped: true },
  { base: '/shop/blog', scoped: true },
  { base: '', scoped: false }
];

if (process.argv[2] === 'probe')
{
  probe().catch(error =>
  {
    console.error(error);
    process.exitCode = 1;
  });
}
else
{
  for (const { base, scoped } of cases)
  {
    test(`BASE_PATH=${base}, SCOPED_ROUTES=${Number(scoped)}`, t =>
    {
      // Закрываем SQLite вместе с дочерним процессом до удаления временной папки на Windows.
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blog-test-'));
      t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
      const result = spawnSync(process.execPath, [__filename, 'probe'], {
        encoding: 'utf8',
        timeout: 30000,
        env: {
          ...process.env,
          BASE_PATH: base,
          SCOPED_ROUTES: String(Number(scoped)),
          SITE_URL: 'https://example.org',
          DB_PATH: path.join(dir, 'blog.db'),
          UPLOADS_DIR: path.join(dir, 'uploads'),
          ADMIN_USER: 'editor',
          ADMIN_PASSWORD: crypto.randomUUID(),
          SECURE_COOKIES: '1'
        }
      });
      assert.equal(result.status, 0, result.stderr);
    });
  }
}

async function probe()
{
  const base = process.env.BASE_PATH;
  const scoped = process.env.SCOPED_ROUTES === '1';
  const prefix = scoped ? base : '';
  const admin = `${prefix}/admin`;
  const app = require('../server');
  const server = app.listen(0, '127.0.0.1');
  await require('node:events').once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const request = (url, options) => fetch(`${origin}${url}`, { redirect: 'manual', ...options });

  try
  {
    const home = await request(`${base}/`);
    assert.equal(home.status, 200);
    const html = await home.text();
    assert.ok(html.includes(`href="https://example.org${base}/"`));
    assert.ok(html.includes(`href="${prefix}/static/css/blog.css`));
    assert.equal((await request(`${prefix}/static/css/blog.css`)).status, 200);
    const sitemap = await request(`${prefix}/sitemap.xml`);
    assert.ok((await sitemap.text()).includes(`<loc>https://example.org${base}/</loc>`));
    assert.equal((await request('/healthz')).status, 200);

    if (scoped)
    {
      const outside = ['/', '/admin/', '/static/css/blog.css', '/sitemap.xml', '/robots.txt'];

      for (const url of outside)
      {
        assert.equal((await request(url)).status, 404, url);
      }

      const redirect = await request(`${base}?q=abc`);
      assert.equal(redirect.headers.get('location'), `${base}/?q=abc`);
    }
    else
    {
      assert.equal((await request('/robots.txt')).status, 200);
    }

    const redirect = await request(`${admin}/`);
    assert.equal(redirect.status, 302);
    assert.ok(redirect.headers.get('location').startsWith(`${admin}/login?`));
    const login = await request(`${admin}/login`, {
      method: 'POST',
      body: new URLSearchParams({
        username: process.env.ADMIN_USER,
        password: process.env.ADMIN_PASSWORD,
        next: '/admin-other/'
      })
    });
    assert.equal(login.headers.get('location'), `${admin}/`);
    const session = login.headers.get('set-cookie');
    assert.ok(session.includes(`Path=${admin};`));
    assert.ok(session.includes('Secure'));
    const cookie = session.split(';')[0];
    const form = await request(`${admin}/articles/new`, { headers: { cookie } });
    assert.equal(form.status, 200);
    const editor = await form.text();
    assert.ok(editor.includes(`action="${admin}/articles/new"`));
    assert.ok(editor.includes(`src="${prefix}/static/admin/article.js`));
    const csrf = editor.match(/name="csrf-token" content="([^"]+)"/)[1];
    const upload = new FormData();
    upload.set('image', new Blob(['test'], { type: 'image/png' }), 'sample.png');
    const result = await request(`${admin}/api/upload`, {
      method: 'POST',
      headers: { cookie, 'X-CSRF-Token': csrf },
      body: upload
    });
    const { file } = await result.json();
    assert.ok(file.url.startsWith(`${prefix}/uploads/`));
    const image = await request(file.url);
    assert.equal(await image.text(), 'test');
    const logout = await request(`${admin}/logout`, {
      method: 'POST',
      headers: { cookie },
      body: new URLSearchParams({ _csrf: csrf })
    });
    assert.equal(logout.headers.get('location'), `${admin}/login`);
    assert.ok(logout.headers.get('set-cookie').includes(`Path=${admin};`));
  }
  finally
  {
    server.close();
  }
}
