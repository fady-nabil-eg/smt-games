// SMT — tiny Supabase REST helper (no SDK, so nothing to install and nothing to break)
(function () {
  const C = window.SMT_CONFIG || {};
  const base = (C.SUPABASE_URL || '').replace(/\/$/, '');
  const key = C.SUPABASE_ANON_KEY || '';

  function headers(extra) {
    return Object.assign({
      'apikey': key,
      'Authorization': 'Bearer ' + key,
      'Content-Type': 'application/json'
    }, extra || {});
  }

  async function req(path, opts) {
    const r = await fetch(base + '/rest/v1/' + path, Object.assign({
      headers: headers()
    }, opts || {}));
    const txt = await r.text();
    if (!r.ok) {
      throw new Error('HTTP ' + r.status + ' ' + txt.slice(0, 200));
    }
    if (!txt) return null;
    try { return JSON.parse(txt); } catch (e) { return null; }
  }

  window.SB = {
    ready: !!base && base.indexOf('PENDING') === -1,
    async createRoom(code, state) {
      return req('rooms', {
        method: 'POST',
        headers: headers({ 'Prefer': 'return=representation' }),
        body: JSON.stringify([{ code: code, state: state }])
      });
    },
    async getRoom(code) {
      const rows = await req('rooms?code=eq.' + encodeURIComponent(code) + '&select=code,state,updated_at');
      return rows && rows.length ? rows[0] : null;
    },
    async putState(code, state) {
      return req('rooms?code=eq.' + encodeURIComponent(code), {
        method: 'PATCH',
        headers: headers({ 'Prefer': 'return=minimal' }),
        body: JSON.stringify({ state: state, updated_at: new Date().toISOString() })
      });
    },
    async sendMove(code, kind, payload) {
      return req('moves', {
        method: 'POST',
        headers: headers({ 'Prefer': 'return=minimal' }),
        body: JSON.stringify([{ code: code, kind: kind, payload: payload || {} }])
      });
    },
    async getMoves(code, afterId) {
      return req('moves?code=eq.' + encodeURIComponent(code) + '&id=gt.' + afterId +
        '&order=id.asc&limit=200&select=id,kind,payload');
    }
  };
})();
