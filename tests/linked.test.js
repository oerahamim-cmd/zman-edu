'use strict';
// מחנך/ת שהוא/היא גם מוביל/ה באותו בית ספר: מנהלת התכנית מחברת את שני החשבונות, ואפשר לעבור ביניהם בלי קוד נוסף.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setup, educatorLogin, leadLogin, managerLogin, EDUCATORS, db } = require('./helpers');

let app;
before(async () => { app = await setup(); });
after(async () => { await app.close(); });

const SCHOOL = 'naomi-shemer', LEAD = 'נטע רוזן', LEAD_CODE = '1357';
const leadId = async () => (await db.get("SELECT id FROM users WHERE role = 'lead' AND name = ?", [LEAD])).id;
const manager = async () => { const c = app.client(); assert.equal((await managerLogin(c)).status, 200); return c; };
const asLead = async () => { const c = app.client(); assert.equal((await leadLogin(c, SCHOOL, LEAD, LEAD_CODE)).status, 200); return c; };

test('בלי חיבור: אין מעבר, ורק מנהלת יכולה לחבר', async () => {
  const lead = await asLead();
  assert.equal((await lead.get('/api/session')).json.user.alsoRole, null);
  assert.equal((await lead.post('/api/me/switch')).status, 404);
  assert.equal((await lead.post(`/api/admin/leads/${await leadId()}/link-educator`)).status, 403);
  const edu = app.client();
  assert.equal((await educatorLogin(edu, 0)).status, 200);
  assert.equal((await edu.post('/api/me/switch')).status, 404);
  assert.equal((await edu.post(`/api/admin/leads/${await leadId()}/link-educator`)).status, 403);
});

test('מנהלת מחברת: נוצר חשבון מחנך/ת, ואפשר לעבור הלוך ושוב בלי קוד', async () => {
  const m = await manager();
  const r = await m.post(`/api/admin/leads/${await leadId()}/link-educator`);
  assert.equal(r.status, 200);
  const edu = await db.get('SELECT id, role, name, school_id, secret_hash, linked_id FROM users WHERE id = ?', [r.json.educatorId]);
  assert.equal(edu.role, 'educator');
  assert.equal(edu.name, LEAD);
  assert.equal(edu.secret_hash, null);
  assert.equal(edu.linked_id, await leadId());
  const list = (await m.get('/api/admin/leads')).json.schools.find((s) => s.slug === SCHOOL).leads.find((l) => l.name === LEAD);
  assert.equal(list.alsoEducator, true);

  const c = await asLead();
  assert.equal((await c.get('/api/session')).json.user.alsoRole, 'educator');
  const oldCookie = c.cookie;
  const sw = await c.post('/api/me/switch');
  assert.equal(sw.status, 200);
  assert.equal(sw.json.user.role, 'educator');
  assert.equal(sw.json.user.alsoRole, 'lead');
  assert.equal((await c.get('/api/me')).status, 200);
  assert.equal((await c.get('/api/lead/overview')).status, 403);
  // הסשן הקודם (של המוביל/ה) נסגר במעבר
  const stale = app.client(); stale.cookie = oldCookie;
  assert.equal((await stale.get('/api/lead/overview')).status, 401);
  const back = await c.post('/api/me/switch');
  assert.equal(back.json.user.role, 'lead');
  assert.equal((await c.get('/api/lead/overview')).status, 200);
});

test('כניסה כמחנך/ת עם הקוד של המוביל/ה עובדת, וקוד שגוי לא', async () => {
  const c = app.client();
  const ok = await c.post('/api/auth/educator/login', { school: SCHOOL, name: LEAD, code: LEAD_CODE });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.user.role, 'educator');
  assert.equal((await app.client().post('/api/auth/educator/login', { school: SCHOOL, name: LEAD, code: '0000' })).status, 401);
});

test('אי אפשר להשתלט על החשבון המחובר עם קוד ההצטרפות של המחנכות', async () => {
  const join = (await app.joinCodes())[SCHOOL];
  const out = app.client();
  const reg = await out.post('/api/auth/educator/register', { school: SCHOOL, name: LEAD, joinCode: join.educator, code: '2468' });
  assert.equal(reg.status, 409);
  const edu = await db.get("SELECT secret_hash FROM users WHERE role = 'educator' AND name = ?", [LEAD]);
  assert.equal(edu.secret_hash, null);
  // גם מחנכת אחרת לא יכולה לעבור למסך המוביל/ה
  const other = app.client();
  assert.equal((await educatorLogin(other, 0)).status, 200);
  assert.equal((await other.post('/api/me/switch')).status, 404);
});

test('ניתוק: אין יותר מעבר, והקוד של המוביל/ה לא פותח את חשבון המחנך/ת', async () => {
  const m = await manager();
  assert.equal((await m.post(`/api/admin/leads/${await leadId()}/unlink`)).status, 200);
  const c = await asLead();
  assert.equal((await c.get('/api/session')).json.user.alsoRole, null);
  assert.equal((await c.post('/api/me/switch')).status, 404);
  assert.equal((await app.client().post('/api/auth/educator/login', { school: SCHOOL, name: LEAD, code: LEAD_CODE })).status, 401);
});

test('חיבור למחנך/ת קיים/ת: אותו חשבון, וכל אחד משני הקודים פותח', async () => {
  const [school, name] = EDUCATORS[0];
  const eduCode = '1000';
  const join = (await app.joinCodes())[school];
  const lc = app.client();
  const reg = await lc.post('/api/auth/lead/register', { school, name, joinCode: join.lead, code: '8642' });
  assert.equal(reg.status, 200);
  const eduId = (await db.get("SELECT id FROM users WHERE role = 'educator' AND name = ?", [name])).id;
  const m = await manager();
  const r = await m.post(`/api/admin/leads/${reg.json.user.id}/link-educator`);
  assert.equal(r.status, 200);
  assert.equal(r.json.educatorId, eduId);
  for (const [role, code] of [['educator', eduCode], ['educator', '8642'], ['lead', eduCode], ['lead', '8642']]) {
    const res = await app.client().post(`/api/auth/${role}/login`, { school, name, code });
    assert.equal(res.status, 200, `${role} ${code}`);
    assert.equal(res.json.user.role, role);
  }
  // הסרת אחד החשבונות מנתקת את החיבור
  assert.equal((await m.post(`/api/admin/leads/${reg.json.user.id}/remove`)).status, 200);
  const e = app.client();
  assert.equal((await educatorLogin(e, 0)).status, 200);
  assert.equal((await e.get('/api/session')).json.user.alsoRole, null);
  assert.equal((await app.client().post('/api/auth/educator/login', { school, name, code: '8642' })).status, 401);
});
