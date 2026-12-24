/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../common/cancellation.js';
import { CancellationError } from '../../common/errors.js';
import { IJsonRpcNotification, IJsonRpcProtocolHandlers, IJsonRpcRequest, JsonRpcError, JsonRpcMessage, JsonRpcProtocol } from '../../common/jsonRpcProtocol.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from './utils.js';

suite('JsonRpcProtocol', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const createProtocol = (handlers: IJsonRpcProtocolHandlers = {}) => {
		const sentMessages: JsonRpcMessage[] = [];
		const protocol = new JsonRpcProtocol(message => sentMessages.push(message), handlers);
		store.add(protocol);
		return { protocol, sentMessages };
	};

	test('sendRequest resolves on success response', async () => {
		const { protocol, sentMessages } = createProtocol();

		const requestPromise = protocol.sendRequest<string>({ method: 'echo', params: { value: 'ok' } });
		const outgoingRequest = sentMessages[0] as IJsonRpcRequest;

		const replies = await protocol.handleMessage({
			jsonrpc: '2.0',
			id: outgoingRequest.id,
			result: 'done'
		});

		const result = await requestPromise;
		assert.strictEqual(result, 'done');
		assert.deepStrictEqual(replies, []);
	});

	test('sendRequest rejects on error response', async () => {
		const { protocol, sentMessages } = createProtocol();

		const requestPromise = protocol.sendRequest({ method: 'fail' });
		const outgoingRequest = sentMessages[0] as IJsonRpcRequest;

		await protocol.handleMessage({
			jsonrpc: '2.0',
			id: outgoingRequest.id,
			error: {
				code: 123,
				message: 'Failure',
				data: { source: 'test' }
			}
		});

		await assert.rejects(requestPromise, error => {
			assert.ok(error instanceof JsonRpcError);
			assert.strictEqual(error.code, 123);
			assert.strictEqual(error.message, 'Failure');
			assert.deepStrictEqual(error.data, { source: 'test' });
			return true;
		});
	});

	test('sendRequest honors cancellation token and invokes onCancel', async () => {
		const { protocol, sentMessages } = createProtocol();
		const cts = new CancellationTokenSource();
		let canceledId: string | number | undefined;

		const requestPromise = protocol.sendRequest(
			{ method: 'cancel-me' },
			cts.token,
			id => canceledId = id,
		);
		const outgoingRequest = sentMessages[0] as IJsonRpcRequest;

		cts.cancel();

		await assert.rejects(requestPromise, error => error instanceof CancellationError);
		assert.strictEqual(canceledId, outgoingRequest.id);

		cts.dispose(true);
	});

	test('cancelPendingRequest rejects active request', async () => {
		const { protocol, sentMessages } = createProtocol();

		const requestPromise = protocol.sendRequest({ method: 'pending' });
		const outgoingRequest = sentMessages[0] as IJsonRpcRequest;
		protocol.cancelPendingRequest(outgoingRequest.id);

		await assert.rejects(requestPromise, error => error instanceof CancellationError);
	});

	test('handleRequest responds with method not found without handler', async () => {
		const { protocol, sentMessages } = createProtocol();

		const replies = await protocol.handleMessage({
			jsonrpc: '2.0',
			id: 7,
			method: 'unknown'
		});

		const expected = [{
			jsonrpc: '2.0',
			id: 7,
			error: {
				code: -32601,
				message: 'Method not found: unknown'
			}
		}];
		assert.deepStrictEqual(sentMessages, expected);
		assert.deepStrictEqual(replies, expected);
	});

	test('handleRequest responds with result and passes cancellation token', async () => {
		let receivedToken: CancellationToken | undefined;
		let wasCanceledDuringHandler: boolean | undefined;
		const { protocol, sentMessages } = createProtocol({
			handleRequest: async (request, token) => {
				receivedToken = token;
				wasCanceledDuringHandler = token.isCancellationRequested;
				return `${request.method}:ok`;
			}
		});

		const replies = await protocol.handleMessage({
			jsonrpc: '2.0',
			id: 9,
			method: 'compute'
		});

		assert.ok(receivedToken);
		assert.strictEqual(wasCanceledDuringHandler, false);
		const expected = [{
			jsonrpc: '2.0',
			id: 9,
			result: 'compute:ok'
		}];
		assert.deepStrictEqual(sentMessages, expected);
		assert.deepStrictEqual(replies, expected);
	});

	test('handleRequest serializes JsonRpcError and returns it', async () => {
		const { protocol, sentMessages } = createProtocol({
			handleRequest: () => {
				throw new JsonRpcError(88, 'bad request', { detail: true });
			}
		});

		const replies = await protocol.handleMessage({
			jsonrpc: '2.0',
			id: 'a',
			method: 'boom'
		});

		const expected = [{
			jsonrpc: '2.0',
			id: 'a',
			error: {
				code: 88,
				message: 'bad request',
				data: { detail: true }
			}
		}];
		assert.deepStrictEqual(sentMessages, expected);
		assert.deepStrictEqual(replies, expected);
	});

	test('handleRequest maps unknown errors to internal error and returns it', async () => {
		const { protocol, sentMessages } = createProtocol({
			handleRequest: () => {
				throw new Error('unexpected');
			}
		});

		const replies = await protocol.handleMessage({
			jsonrpc: '2.0',
			id: 'b',
			method: 'explode'
		});

		const expected = [{
			jsonrpc: '2.0',
			id: 'b',
			error: {
				code: -32603,
				message: 'unexpected'
			}
		}];
		assert.deepStrictEqual(sentMessages, expected);
		assert.deepStrictEqual(replies, expected);
	});

	test('handleMessage processes batch sequentially', async () => {
		const sequence: string[] = [];
		const gate = new DeferredPromise<void>();
		const { protocol } = createProtocol({
			handleRequest: async () => {
				sequence.push('request:start');
				await gate.p;
				sequence.push('request:end');
				return true;
			},
			handleNotification: () => {
				sequence.push('notification');
			}
		});

		const request: IJsonRpcRequest = {
			jsonrpc: '2.0',
			id: 1,
			method: 'first'
		};
		const notification: IJsonRpcNotification = {
			jsonrpc: '2.0',
			method: 'second'
		};

		const handlingPromise = protocol.handleMessage([request, notification]);
		assert.deepStrictEqual(sequence, ['request:start']);

		gate.complete();
		const replies = await handlingPromise;

		assert.deepStrictEqual(sequence, ['request:start', 'request:end', 'notification']);
		assert.deepStrictEqual(replies, [{ jsonrpc: '2.0', id: 1, result: true }]);
	});

	test('releases a request when it is handled', async () => {
		const gate = new DeferredPromise<boolean>();
		const { protocol } = createProtocol({
			handleRequest: request => {
				switch (request.method) {
					case 'sync': return true;
					case 'async': return gate.p;
					default: throw new Error('unexpected');
				}
			}
		});
		// eslint-disable-next-line local/code-no-bracket-notation-for-identifiers -- Inspect protocol-owned registrations without exposing test-only API.
		const registrations = protocol['_store']['_toDispose'];
		const sizes = [registrations.size];
		const request = (id: number, method: string) => protocol.handleMessage({ jsonrpc: '2.0', id, method });

		await request(1, 'sync');
		sizes.push(registrations.size);
		await request(2, 'throws');
		sizes.push(registrations.size);
		const pending = request(3, 'async');
		sizes.push(registrations.size);
		gate.complete(true);
		await pending;
		sizes.push(registrations.size);

		assert.deepStrictEqual(sizes, [0, 0, 0, 1, 0]);
	});

	test('dispose cancels a request that is still being handled', async () => {
		const gate = new DeferredPromise<boolean>();
		let token: CancellationToken | undefined;
		const { protocol } = createProtocol({
			handleRequest: (_request, requestToken) => {
				token = requestToken;
				return gate.p;
			}
		});

		const pending = protocol.handleMessage({ jsonrpc: '2.0', id: 1, method: 'slow' });
		const cancelledBefore = token?.isCancellationRequested;
		protocol.dispose();
		const cancelledAfter = token?.isCancellationRequested;
		gate.complete(true);
		await pending;

		assert.deepStrictEqual({ cancelledBefore, cancelledAfter }, { cancelledBefore: false, cancelledAfter: true });
	});
});
