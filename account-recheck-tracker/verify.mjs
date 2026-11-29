const base = process.env.RECHECK_URL;
const key = process.env.RECHECK_KEY;

if (!base || !key) throw new Error('RECHECK_URL and RECHECK_KEY are required');

const health = await fetch(`${base}/health`).then(response => response.json());
const loginResponse = await fetch(`${base}/api/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ key }),
});
if (!loginResponse.ok) throw new Error(`Login failed: ${loginResponse.status}`);
const cookie = loginResponse.headers.getSetCookie()[0].split(';')[0];
const request = (path, options = {}) => fetch(`${base}${path}`, {
  ...options,
  headers: { cookie, 'content-type': 'application/json', ...(options.headers || {}) },
}).then(async response => {
  if (!response.ok) throw new Error(`${path} failed: ${response.status} ${await response.text()}`);
  return response.json();
});

const initial = await request('/api/accounts');
const first = initial.accounts[0];
await request('/api/status', {
  method: 'POST',
  body: JSON.stringify({ id: first.id, status: 'unused', note: 'deployment test' }),
});
const marked = await request('/api/accounts');
const unusedPersisted = marked.statuses[first.id]?.status === 'unused';
await request('/api/status', {
  method: 'POST',
  body: JSON.stringify({ id: first.id, status: 'pending', note: '' }),
});
const reset = await request('/api/accounts');

const groups = Object.fromEntries(Object.entries(Object.groupBy(initial.accounts, account => account.group)).map(([group, accounts]) => [group, accounts.length]));
console.log(JSON.stringify({
  health: health.ok,
  healthAccounts: health.accounts,
  apiAccounts: initial.accounts.length,
  unusedPersisted,
  testReset: !reset.statuses[first.id],
  groups,
}));
