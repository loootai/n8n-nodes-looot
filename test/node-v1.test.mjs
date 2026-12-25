// Offline: checks the HTTP request each operation of node version 1 sends. Runs against dist/.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const { Looot } = require('../dist/nodes/Looot/Looot.node.js');

const BASE = 'https://api.looot.ai';

async function execute(params, { answer = async () => ({ ok: true }), items = 1, credentials = {}, continueOnFail = false } = {}) {
	const sent = [];
	const context = {
		getInputData: () => Array.from({ length: items }, () => ({ json: {} })),
		getCredentials: async () => ({ accessToken: 'test-token', baseUrl: BASE, ...credentials }),
		getNodeParameter: (name, _item, fallback) => (name in params ? params[name] : fallback),
		getExecutionId: () => 'exec-1',
		getNode: () => ({ name: 'looot', type: 'looot', typeVersion: 1, parameters: {} }),
		continueOnFail: () => continueOnFail,
		helpers: {
			httpRequestWithAuthentication: async (credentialName, options) => {
				assert.equal(credentialName, 'loootApi');
				sent.push(options);
				return answer(options);
			},
		},
	};
	const [output] = await new Looot().execute.call(context);
	return { sent, output };
}

const RUN = { operation: 'run', idempotencyKey: '', fallback: true, maxCostUsd: 0, wait: 20 };
const input = { first_name: 'Ada', last_name: 'Lovelace', domain: 'example.com' };

const cases = [
	{
		name: 'balance',
		params: { operation: 'balance' },
		expected: { method: 'GET', url: `${BASE}/v1/balance`, qs: {} },
	},
	{
		name: 'getRun encodes the id as one path segment',
		params: { operation: 'getRun', runId: 'run/1' },
		expected: { method: 'GET', url: `${BASE}/v1/runs/run%2F1`, qs: {} },
	},
	{
		name: 'inspect an endpoint',
		params: { operation: 'inspect', endpointId: 'icypeas-email-verify' },
		expected: { method: 'GET', url: `${BASE}/v1/operations/icypeas-email-verify`, qs: {} },
	},
	{
		name: 'inspect a job lists its endpoints',
		params: { operation: 'inspect', endpointId: 'job:people.email.find' },
		expected: { method: 'GET', url: `${BASE}/v1/catalog/search`, qs: { capability: 'people.email.find', limit: 20 } },
	},
	{
		name: 'searchCatalog sends set filters only',
		params: {
			operation: 'searchCatalog',
			query: 'find a work email',
			limit: 5,
			filters: { category: 'people', provider: '', maxPriceMicros: 0, prefer: 'cheapest', runnableNowOnly: true },
		},
		expected: {
			method: 'GET',
			url: `${BASE}/v1/catalog/search`,
			qs: { q: 'find a work email', limit: 5, category: 'people', prefer: 'cheapest' },
		},
	},
	{
		name: 'run posts the documented body',
		params: { ...RUN, endpointId: 'job:people.email.find', input: JSON.stringify(input) },
		expected: {
			method: 'POST',
			url: `${BASE}/v1/runs`,
			qs: {},
			body: { endpointId: 'job:people.email.find', input, idempotencyKey: 'n8n-exec-1-0', wait: 20, fallback: true },
		},
	},
	{
		name: 'run with its own key and a cost cap',
		params: { ...RUN, endpointId: 'x', input, idempotencyKey: ' lead-1 ', maxCostUsd: 0.05, wait: 0 },
		expected: {
			method: 'POST',
			url: `${BASE}/v1/runs`,
			qs: {},
			body: { endpointId: 'x', input, idempotencyKey: 'lead-1', wait: 0, fallback: { enabled: true, maxCostUsd: 0.05 } },
		},
	},
	{
		name: 'run without fallback',
		params: { ...RUN, endpointId: 'x', input: '{}', fallback: false },
		expected: {
			method: 'POST',
			url: `${BASE}/v1/runs`,
			qs: {},
			body: { endpointId: 'x', input: {}, idempotencyKey: 'n8n-exec-1-0', wait: 20 },
		},
	},
];

for (const { name, params, expected } of cases) {
	test(name, async () => {
		const { sent, output } = await execute(params);
		assert.deepEqual(sent, [{ ...expected, json: true }]);
		assert.deepEqual(output, [{ json: { ok: true }, pairedItem: { item: 0 } }]);
	});
}

test('each item gets its own idempotency key', async () => {
	const { sent } = await execute({ ...RUN, endpointId: 'x', input: '{}' }, { items: 2 });
	assert.deepEqual(sent.map((o) => o.body.idempotencyKey), ['n8n-exec-1-0', 'n8n-exec-1-1']);
});

test('the credential base URL wins, without its trailing slash', async () => {
	const { sent } = await execute({ operation: 'balance' }, { credentials: { baseUrl: 'http://localhost:8787/' } });
	assert.equal(sent[0].url, 'http://localhost:8787/v1/balance');
});

test('runnableNowOnly drops endpoints that cannot run now', async () => {
	const answer = async () => ({ endpoints: [{ id: 'a', runnableNow: false }, { id: 'b', runnableNow: true }, { id: 'c' }] });
	const ids = async (filters) => {
		const { output } = await execute({ operation: 'searchCatalog', query: 'x', limit: 5, filters }, { answer });
		return output[0].json.endpoints.map((e) => e.id);
	};
	assert.deepEqual(await ids({}), ['b', 'c']);
	assert.deepEqual(await ids({ runnableNowOnly: false }), ['a', 'b', 'c']);
});

test('invalid input JSON fails the item and sends nothing', async () => {
	const params = { ...RUN, endpointId: 'x', input: '{bad' };
	const { sent, output } = await execute(params, { continueOnFail: true });
	assert.equal(sent.length, 0);
	assert.match(output[0].json.error, /JSON/);
	await assert.rejects(execute(params), { name: 'NodeApiError' });
});
