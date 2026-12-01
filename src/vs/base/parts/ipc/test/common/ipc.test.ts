/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../common/async.js';
import { VSBuffer } from '../../../../common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../common/cancellation.js';
import { canceled } from '../../../../common/errors.js';
import { Emitter, Event } from '../../../../common/event.js';
import { DisposableStore } from '../../../../common/lifecycle.js';
import { isEqual } from '../../../../common/resources.js';
import { URI } from '../../../../common/uri.js';
import { BufferReader, BufferWriter, ChannelClient, ChannelServer, ClientConnectionEvent, deserialize, findNonPlainData, getDelayedChannel, IChannel, IChannelMessagePassingProtocol, IMessagePassingProtocol, IpcSafe, ipcSafe, IPCClient, IPCServer, IServerChannel, IStructuredCloneMessagePassingProtocol, ProxyChannel, serialize, setStructuredCloneValidation, StructuredCloneMessage, toIpcUri } from '../../common/ipc.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../test/common/utils.js';

class QueueProtocol implements IMessagePassingProtocol {

	private buffering = true;
	private buffers: VSBuffer[] = [];

	private readonly _onMessage = new Emitter<VSBuffer>({
		onDidAddFirstListener: () => {
			for (const buffer of this.buffers) {
				this._onMessage.fire(buffer);
			}

			this.buffers = [];
			this.buffering = false;
		},
		onDidRemoveLastListener: () => {
			this.buffering = true;
		}
	});

	readonly onMessage = this._onMessage.event;
	other!: QueueProtocol;

	send(buffer: VSBuffer): void {
		this.other.receive(buffer);
	}

	protected receive(buffer: VSBuffer): void {
		if (this.buffering) {
			this.buffers.push(buffer);
		} else {
			this._onMessage.fire(buffer);
		}
	}
}

function createProtocolPair(): [IMessagePassingProtocol, IMessagePassingProtocol] {
	const one = new QueueProtocol();
	const other = new QueueProtocol();
	one.other = other;
	other.other = one;

	return [one, other];
}

/**
 * Like {@link QueueProtocol}, but structured-clones every message like Electron IPC
 * and message ports do (including throwing for values that cannot be cloned).
 */
class StructuredCloneQueueProtocol implements IStructuredCloneMessagePassingProtocol {

	readonly type = 'structuredClone';
	readonly sent: StructuredCloneMessage[] = [];

	private buffering = true;
	private messages: StructuredCloneMessage[] = [];

	private readonly _onMessage = new Emitter<StructuredCloneMessage>({
		onDidAddFirstListener: () => {
			for (const message of this.messages) {
				this._onMessage.fire(message);
			}

			this.messages = [];
			this.buffering = false;
		},
		onDidRemoveLastListener: () => {
			this.buffering = true;
		}
	});

	readonly onMessage = this._onMessage.event;
	other!: StructuredCloneQueueProtocol;

	send(message: StructuredCloneMessage): void {
		const cloned = structuredClone(message);
		this.sent.push(message);
		this.other.receive(cloned);
	}

	protected receive(message: StructuredCloneMessage): void {
		if (this.buffering) {
			this.messages.push(message);
		} else {
			this._onMessage.fire(message);
		}
	}
}

function createStructuredCloneProtocolPair(): [StructuredCloneQueueProtocol, StructuredCloneQueueProtocol] {
	const one = new StructuredCloneQueueProtocol();
	const other = new StructuredCloneQueueProtocol();
	one.other = other;
	other.other = one;

	return [one, other];
}

class TestIPCClient extends IPCClient<string> {

	private readonly _onDidDisconnect = new Emitter<void>();
	readonly onDidDisconnect = this._onDidDisconnect.event;

	constructor(protocol: IChannelMessagePassingProtocol, id: string) {
		super(protocol, id);
	}

	override dispose(): void {
		this._onDidDisconnect.fire();
		super.dispose();
	}
}

class TestIPCServer extends IPCServer<string> {

	private readonly onDidClientConnect: Emitter<ClientConnectionEvent>;

	constructor(private readonly structuredClone = false) {
		const onDidClientConnect = new Emitter<ClientConnectionEvent>();
		super(onDidClientConnect.event);
		this.onDidClientConnect = onDidClientConnect;
	}

	createConnection(id: string): IPCClient<string> {
		const [pc, ps] = this.structuredClone ? createStructuredCloneProtocolPair() : createProtocolPair();
		const client = new TestIPCClient(pc, id);

		this.onDidClientConnect.fire({
			protocol: ps,
			onDidClientDisconnect: client.onDidDisconnect
		});

		return client;
	}
}

const TestChannelId = 'testchannel';

interface ITestService {
	marco(): Promise<string>;
	error(message: string): Promise<void>;
	neverComplete(): Promise<void>;
	neverCompleteCT(cancellationToken: CancellationToken): Promise<void>;
	buffersLength(buffers: VSBuffer[]): Promise<number>;
	marshall(uri: URI): Promise<URI>;
	context(): Promise<unknown>;

	readonly onPong: Event<string>;
}

class TestService implements ITestService {

	private readonly disposables = new DisposableStore();

	private readonly _onPong = new Emitter<string>();
	readonly onPong = this._onPong.event;
	get hasPongListeners(): boolean { return this._onPong.hasListeners(); }

	marco(): Promise<string> {
		return Promise.resolve('polo');
	}

	error(message: string): Promise<void> {
		return Promise.reject(new Error(message));
	}

	neverComplete(): Promise<void> {
		return new Promise(_ => { });
	}

	neverCompleteCT(cancellationToken: CancellationToken): Promise<void> {
		if (cancellationToken.isCancellationRequested) {
			return Promise.reject(canceled());
		}

		return new Promise((_, e) => this.disposables.add(cancellationToken.onCancellationRequested(() => e(canceled()))));
	}

	buffersLength(buffers: VSBuffer[]): Promise<number> {
		return Promise.resolve(buffers.reduce((r, b) => r + b.buffer.length, 0));
	}

	ping(msg: string): void {
		this._onPong.fire(msg);
	}

	marshall(uri: URI): Promise<URI> {
		return Promise.resolve(uri);
	}

	context(context?: unknown): Promise<unknown> {
		return Promise.resolve(context);
	}

	dispose() {
		this.disposables.dispose();
	}
}

class TestChannel implements IServerChannel {

	constructor(private service: ITestService) { }

	call(_: unknown, command: string, arg: any, cancellationToken: CancellationToken): Promise<any> {
		switch (command) {
			case 'marco': return this.service.marco();
			case 'error': return this.service.error(arg);
			case 'neverComplete': return this.service.neverComplete();
			case 'neverCompleteCT': return this.service.neverCompleteCT(cancellationToken);
			case 'buffersLength': return this.service.buffersLength(arg);
			default: return Promise.reject(new Error('not implemented'));
		}
	}

	listen(_: unknown, event: string, arg?: any): Event<any> {
		switch (event) {
			case 'onPong': return this.service.onPong;
			default: throw new Error('not implemented');
		}
	}
}

class TestChannelClient implements ITestService {

	get onPong(): Event<string> {
		return this.channel.listen('onPong');
	}

	constructor(private channel: IChannel) { }

	marco(): Promise<string> {
		return this.channel.call('marco');
	}

	error(message: string): Promise<void> {
		return this.channel.call('error', message);
	}

	neverComplete(): Promise<void> {
		return this.channel.call('neverComplete');
	}

	neverCompleteCT(cancellationToken: CancellationToken): Promise<void> {
		return this.channel.call('neverCompleteCT', undefined, cancellationToken);
	}

	buffersLength(buffers: VSBuffer[]): Promise<number> {
		return this.channel.call('buffersLength', buffers);
	}

	marshall(uri: URI): Promise<URI> {
		return this.channel.call('marshall', uri);
	}

	context(): Promise<unknown> {
		return this.channel.call('context');
	}
}

suite('Base IPC', function () {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('delayed channel handles rejected listeners', async () => {
		const error = new Error('Channel unavailable');
		const channel = getDelayedChannel<IChannel>(Promise.reject(error));
		store.add(channel.listen('event')(() => { }));

		await assert.rejects(channel.call('command'), error);
		await timeout(0);
	});

	test('createProtocolPair', async function () {
		const [clientProtocol, serverProtocol] = createProtocolPair();

		const b1 = VSBuffer.alloc(0);
		clientProtocol.send(b1);

		const b3 = VSBuffer.alloc(0);
		serverProtocol.send(b3);

		const b2 = await Event.toPromise(serverProtocol.onMessage);
		const b4 = await Event.toPromise(clientProtocol.onMessage);

		assert.strictEqual(b1, b2);
		assert.strictEqual(b3, b4);
	});

	suite('ignored messages', function () {

		/**
		 * A message whose body cannot be decoded (an object whose JSON is
		 * invalid), so decoding it throws.
		 */
		function createMessageWithUndecodableBody(header: unknown): VSBuffer {
			const writer = new BufferWriter();
			serialize(writer, header);
			writer.write(VSBuffer.wrap(Uint8Array.of(5 /* DataType.Object */, 1 /* length */, '{'.charCodeAt(0))));
			const message = writer.buffer;
			writer.dispose();
			return message;
		}

		function createProtocol() {
			const errors: unknown[] = [];
			const onMessage = store.add(new Emitter<VSBuffer>({ onListenerError: error => errors.push(error) }));
			const protocol: IMessagePassingProtocol = { onMessage: onMessage.event, send: () => { } };
			return { errors, protocol, receive: (message: VSBuffer) => onMessage.fire(message) };
		}

		test('channel server does not decode the body of responses', function () {
			const { errors, protocol, receive } = createProtocol();
			store.add(new ChannelServer(protocol, 'ctx'));

			receive(createMessageWithUndecodableBody([201 /* ResponseType.PromiseSuccess */, 1]));
			receive(createMessageWithUndecodableBody([204 /* ResponseType.EventFire */, 2]));

			assert.deepStrictEqual(errors, []);
		});

		test('channel client does not decode the body of requests', function () {
			const { errors, protocol, receive } = createProtocol();
			store.add(new ChannelClient(protocol));

			receive(createMessageWithUndecodableBody([100 /* RequestType.Promise */, 1, 'channel', 'command']));
			receive(createMessageWithUndecodableBody([102 /* RequestType.EventListen */, 2, 'channel', 'event']));

			assert.deepStrictEqual(errors, []);
		});

		test('the handled side still decodes the body', function () {
			const { errors, protocol, receive } = createProtocol();
			store.add(new ChannelClient(protocol));

			receive(createMessageWithUndecodableBody([201 /* ResponseType.PromiseSuccess */, 1]));

			assert.strictEqual(errors.length, 1);
			assert.ok(errors[0] instanceof SyntaxError);
		});
	});

	suite('structured clone', function () {

		let restoreValidation: () => void;
		setup(() => restoreValidation = setStructuredCloneValidation('throw'));
		teardown(() => restoreValidation());

		function createChannelPair<T extends IServerChannel<string>>(serverChannel: T): { channel: IChannel; clientProtocol: StructuredCloneQueueProtocol; serverProtocol: StructuredCloneQueueProtocol } {
			const [clientProtocol, serverProtocol] = createStructuredCloneProtocolPair();
			const client = store.add(new ChannelClient(clientProtocol));
			const server = store.add(new ChannelServer(serverProtocol, 'ctx'));
			server.registerChannel('channel', serverChannel);
			return { channel: client.getChannel('channel'), clientProtocol, serverProtocol };
		}

		function createEchoChannel(received: unknown[] = []): IServerChannel<string> {
			return {
				call: async (_ctx: string, command: string, arg?: any) => {
					received.push(arg);
					return arg;
				},
				listen: () => Event.None,
			};
		}

		test('calls, errors, cancellation and events', async function () {
			const server = store.add(new TestIPCServer(true));
			const service = store.add(new TestService());
			server.registerChannel(TestChannelId, new TestChannel(service));
			const client = store.add(server.createConnection('client1'));
			const ipcService = new TestChannelClient(client.getChannel(TestChannelId));

			assert.strictEqual(await ipcService.marco(), 'polo');
			await assert.rejects(ipcService.error('nice error'), (error: Error) => error.message === 'nice error');

			const cancellationTokenSource = new CancellationTokenSource();
			const promise = ipcService.neverCompleteCT(cancellationTokenSource.token);
			cancellationTokenSource.cancel();
			await assert.rejects(promise, (error: Error) => error.message === 'Canceled');
			cancellationTokenSource.dispose();

			const messages: string[] = [];
			const listener = ipcService.onPong(message => messages.push(message));
			await timeout(0);
			service.ping('hello');
			await timeout(0);
			assert.deepStrictEqual(messages, ['hello']);
			listener.dispose();
		});

		test('VSBuffer as body and as array elements', async function () {
			const received: unknown[] = [];
			const { channel } = createChannelPair(createEchoChannel(received));

			const result = await channel.call<VSBuffer>('echo', VSBuffer.fromString('body'));
			assert.ok(result instanceof VSBuffer);
			assert.strictEqual(result.toString(), 'body');
			assert.ok(received[0] instanceof VSBuffer);

			const nested = await channel.call<unknown[]>('echo', [VSBuffer.fromString('a'), [VSBuffer.fromString('b')], { plain: 1 }, undefined]);
			assert.ok(nested[0] instanceof VSBuffer);
			assert.strictEqual((nested[0] as VSBuffer).toString(), 'a');
			assert.ok((nested[1] as unknown[])[0] instanceof VSBuffer);
			assert.deepStrictEqual(nested[2], { plain: 1 });
			assert.strictEqual(nested.length, 4);
		});

		test('sends small buffer views with an exact-size backing store', async function () {
			const { channel, clientProtocol } = createChannelPair(createEchoChannel());
			const view = new Uint8Array(new ArrayBuffer(1024), 16, 4).fill(7);

			const result = await channel.call<VSBuffer>('echo', VSBuffer.wrap(view));

			assert.deepStrictEqual([...result.buffer], [7, 7, 7, 7]);
			const [, body] = clientProtocol.sent.at(-1) as [unknown, Record<string, Uint8Array>];
			const bytes = Object.values(body)[0];
			assert.strictEqual(bytes.buffer.byteLength, 4);
		});

		test('URI is revived by ProxyChannel without converting it first', async function () {
			const server = store.add(new TestIPCServer(true));
			const service = store.add(new TestService());
			server.registerChannel(TestChannelId, ProxyChannel.fromService(service, store.add(new DisposableStore())));
			const client = store.add(server.createConnection('client1'));
			const ipcService = ProxyChannel.toService<ITestService>(client.getChannel(TestChannelId));

			const uri = URI.file('/foo/bar');
			const result = await ipcService.marshall(uri);

			assert.ok(result instanceof URI);
			assert.ok(isEqual(result, uri));
		});

		test('falls back to the buffer encoding for values that cannot be cloned', async function () {
			setStructuredCloneValidation('off');
			const received: unknown[] = [];
			const { channel } = createChannelPair(createEchoChannel(received));

			const result = await channel.call('echo', { value: 1, callback: () => { } });

			// like `JSON.stringify`, the buffer encoding drops functions
			assert.deepStrictEqual(received, [{ value: 1 }]);
			assert.deepStrictEqual(result, { value: 1 });
		});

		test('validation reports data that is not plain', async function () {
			const { channel } = createChannelPair(createEchoChannel());

			await assert.rejects(channel.call('echo', { map: new Map() }), (error: Error) => error.message.includes('channel.echo: body.map is an instance of Map'));
			assert.strictEqual(await channel.call('echo', { uri: URI.file('/foo'), list: [1, 'two', null] }).then(() => 'ok'), 'ok');
		});

		test('findNonPlainData', function () {
			class WithMethod { method() { } }
			class DataOnly { value = 1; }
			assert.strictEqual(findNonPlainData({ a: [1, 'b', null, undefined], c: { d: true } }), undefined);
			assert.strictEqual(findNonPlainData({ uri: URI.file('/foo'), bytes: new Uint8Array(2) }), undefined);
			assert.strictEqual(findNonPlainData({ data: new DataOnly() }), undefined);
			assert.strictEqual(findNonPlainData({ a: { b: () => { } } }), 'body.a.b is a function');
			assert.strictEqual(findNonPlainData({ date: new Date() }), 'body.date is an instance of Date');
			assert.strictEqual(findNonPlainData([new WithMethod()]), 'body.0 is an instance of WithMethod');
			assert.strictEqual(findNonPlainData({ buffer: VSBuffer.alloc(1) }), 'body.buffer is an instance of VSBuffer');
		});

		test('IpcSafe', function () {
			interface Dto { readonly name: string; readonly uri: ReturnType<typeof toIpcUri>; readonly bytes: Uint8Array; readonly items: readonly { readonly id: number }[] }
			const dto: Dto = { name: 'a', uri: toIpcUri(URI.file('/foo')), bytes: new Uint8Array(1), items: [{ id: 1 }] };
			assert.strictEqual(ipcSafe(dto), dto);

			// @ts-expect-error URI must be converted explicitly
			ipcSafe({ uri: URI.file('/foo') });
			// @ts-expect-error functions cannot be sent
			ipcSafe({ callback: () => { } });
			// @ts-expect-error VSBuffer is only supported as the whole body or as array elements
			ipcSafe({ buffer: VSBuffer.alloc(1) });

			type Check = IpcSafe<{ a: string[] }>;
			const check: Check = { a: ['x'] };
			assert.deepStrictEqual(check, { a: ['x'] });
		});
	});

	suite('one to one', function () {
		let server: IPCServer;
		let client: IPCClient;
		let service: TestService;
		let ipcService: ITestService;

		setup(function () {
			service = store.add(new TestService());
			const testServer = store.add(new TestIPCServer());
			server = testServer;

			server.registerChannel(TestChannelId, new TestChannel(service));

			client = store.add(testServer.createConnection('client1'));
			ipcService = new TestChannelClient(client.getChannel(TestChannelId));
		});

		test('call success', async function () {
			const r = await ipcService.marco();
			return assert.strictEqual(r, 'polo');
		});

		test('call error', async function () {
			try {
				await ipcService.error('nice error');
				return assert.fail('should not reach here');
			} catch (err) {
				return assert.strictEqual(err.message, 'nice error');
			}
		});

		test('cancel call with cancelled cancellation token', async function () {
			try {
				await ipcService.neverCompleteCT(CancellationToken.Cancelled);
				return assert.fail('should not reach here');
			} catch (err) {
				return assert(err.message === 'Canceled');
			}
		});

		test('cancel call with cancellation token (sync)', function () {
			const cts = new CancellationTokenSource();
			const promise = ipcService.neverCompleteCT(cts.token).then(
				_ => assert.fail('should not reach here'),
				err => assert(err.message === 'Canceled')
			);

			cts.cancel();

			return promise;
		});

		test('cancel call with cancellation token (async)', function () {
			const cts = new CancellationTokenSource();
			const promise = ipcService.neverCompleteCT(cts.token).then(
				_ => assert.fail('should not reach here'),
				err => assert(err.message === 'Canceled')
			);

			setTimeout(() => cts.cancel());

			return promise;
		});

		test('listen to events', async function () {
			const messages: string[] = [];

			store.add(ipcService.onPong(msg => messages.push(msg)));
			await timeout(0);

			assert.deepStrictEqual(messages, []);
			service.ping('hello');
			await timeout(0);

			assert.deepStrictEqual(messages, ['hello']);
			service.ping('world');
			await timeout(0);

			assert.deepStrictEqual(messages, ['hello', 'world']);
		});

		test('unbuffered events subscribe lazily', function () {
			const service = store.add(new TestService());
			const channelDisposables = store.add(new DisposableStore());
			const channel = ProxyChannel.fromService(service, channelDisposables, { unbufferedEvents: ['onPong'] });
			const onPong = channel.listen<string>('context', 'onPong');
			const messages: string[] = [];

			service.ping('before');
			assert.strictEqual(service.hasPongListeners, false);

			const listener = channelDisposables.add(onPong(message => messages.push(message)));
			assert.strictEqual(service.hasPongListeners, true);
			service.ping('after');
			channelDisposables.delete(listener);

			assert.deepStrictEqual({ messages, hasPongListeners: service.hasPongListeners }, {
				messages: ['after'],
				hasPongListeners: false
			});
		});

		test('listen to events (resubscribe)', async function () {
			const onPong = ipcService.onPong;
			const messages: string[] = [];

			const disposable1 = onPong(msg => messages.push(msg));
			await timeout(0);
			assert.deepStrictEqual(messages, []);
			service.ping('hello');
			await timeout(0);
			assert.deepStrictEqual(messages, ['hello']);
			disposable1.dispose();

			const disposable2 = onPong(msg => (messages as string[]).push(msg));
			await timeout(0);
			assert.deepStrictEqual(messages, ['hello']);
			service.ping('world');
			await timeout(0);
			assert.deepStrictEqual(messages, ['hello', 'world']);
			disposable2.dispose();
		});

		test('buffers in arrays', async function () {
			const r = await ipcService.buffersLength([VSBuffer.alloc(2), VSBuffer.alloc(3)]);
			return assert.strictEqual(r, 5);
		});

		test('round trips numbers', () => {
			const input = [
				0,
				1,
				-1,
				12345,
				-12345,
				42.6,
				123412341234
			];

			const writer = new BufferWriter();
			serialize(writer, input);
			assert.deepStrictEqual(deserialize(new BufferReader(writer.buffer)), input);
		});

		test('BufferWriter releases its buffers on dispose', () => {
			const writer = new BufferWriter();
			serialize(writer, ['a', 'b', 'c']);
			assert.ok(writer.buffer.byteLength > 0);

			writer.dispose();

			// After dispose the writer no longer retains the serialized buffers, so
			// `buffer` is empty. This guards against a thrown error's captured stack
			// pinning large intermediate buffers (see ChannelClient/ChannelServer.send).
			assert.strictEqual(writer.buffer.byteLength, 0);
		});

		test('request rejects (and cleans up) when serialization throws on the deferred path', async function () {
			// Reproduces the leak where a synchronous serialization failure left a
			// dangling entry in `ChannelClient.handlers` (and, on the uninitialized
			// path, a permanently pending promise). We make a call *before* the
			// client is initialized so the request is deferred until init; when it
			// finally serializes, a circular argument makes `JSON.stringify` throw.
			const clientIncoming = store.add(new Emitter<VSBuffer>());
			const clientProtocol: IMessagePassingProtocol = {
				onMessage: clientIncoming.event,
				send: () => { /* client outbound is irrelevant to this test */ }
			};
			const serverOutbox: VSBuffer[] = [];
			const serverProtocol: IMessagePassingProtocol = {
				onMessage: Event.None,
				send: buffer => serverOutbox.push(buffer)
			};

			const channelClient = store.add(new ChannelClient(clientProtocol));
			// Constructing the server emits an Initialize message into its outbox.
			store.add(new ChannelServer(serverProtocol, 'ctx'));

			// Issue the call while the client is still uninitialized: it is queued
			// behind `whenInitialized()` rather than serialized immediately.
			const circular: Record<string, unknown> = {};
			circular.self = circular;
			const resultPromise = channelClient.getChannel('testchannel').call('cmd', circular);

			// Deliver the server's Initialize so the deferred request runs and throws.
			assert.strictEqual(serverOutbox.length, 1);
			clientIncoming.fire(serverOutbox[0]);

			await assert.rejects(resultPromise);
		});
	});

	suite('one to one (proxy)', function () {
		let server: IPCServer;
		let client: IPCClient;
		let service: TestService;
		let ipcService: ITestService;

		const disposables = new DisposableStore();

		setup(function () {
			service = store.add(new TestService());
			const testServer = disposables.add(new TestIPCServer());
			server = testServer;

			server.registerChannel(TestChannelId, ProxyChannel.fromService(service, disposables));

			client = disposables.add(testServer.createConnection('client1'));
			ipcService = ProxyChannel.toService(client.getChannel(TestChannelId));
		});

		teardown(function () {
			disposables.clear();
		});

		test('call success', async function () {
			const r = await ipcService.marco();
			return assert.strictEqual(r, 'polo');
		});

		test('call error', async function () {
			try {
				await ipcService.error('nice error');
				return assert.fail('should not reach here');
			} catch (err) {
				return assert.strictEqual(err.message, 'nice error');
			}
		});

		test('listen to events', async function () {
			const messages: string[] = [];

			disposables.add(ipcService.onPong(msg => messages.push(msg)));
			await timeout(0);

			assert.deepStrictEqual(messages, []);
			service.ping('hello');
			await timeout(0);

			assert.deepStrictEqual(messages, ['hello']);
			service.ping('world');
			await timeout(0);

			assert.deepStrictEqual(messages, ['hello', 'world']);
		});

		test('listen to events (resubscribe)', async function () {
			const onPong = ipcService.onPong;
			const messages: string[] = [];

			const disposable1 = onPong(msg => messages.push(msg));
			await timeout(0);
			assert.deepStrictEqual(messages, []);
			service.ping('hello');
			await timeout(0);
			assert.deepStrictEqual(messages, ['hello']);
			disposable1.dispose();

			const disposable2 = onPong(msg => (messages as string[]).push(msg));
			await timeout(0);
			assert.deepStrictEqual(messages, ['hello']);
			service.ping('world');
			await timeout(0);
			assert.deepStrictEqual(messages, ['hello', 'world']);
			disposable2.dispose();
		});

		test('marshalling uri', async function () {
			const uri = URI.file('foobar');
			const r = await ipcService.marshall(uri);
			assert.ok(r instanceof URI);
			return assert.ok(isEqual(r, uri));
		});

		test('buffers in arrays', async function () {
			const r = await ipcService.buffersLength([VSBuffer.alloc(2), VSBuffer.alloc(3)]);
			return assert.strictEqual(r, 5);
		});

		test('proxy is not a thenable', async function () {
			// A thenable proxy would forward `then` over the channel and never settle.
			assert.strictEqual((ipcService as unknown as { then?: unknown }).then, undefined);

			const awaited = await (async () => ipcService)();
			assert.strictEqual(await awaited.marco(), 'polo');
		});
	});

	suite('one to one (proxy, extra context)', function () {
		let server: IPCServer;
		let client: IPCClient;
		let service: TestService;
		let ipcService: ITestService;

		const disposables = new DisposableStore();

		setup(function () {
			service = store.add(new TestService());
			const testServer = disposables.add(new TestIPCServer());
			server = testServer;

			server.registerChannel(TestChannelId, ProxyChannel.fromService(service, disposables));

			client = disposables.add(testServer.createConnection('client1'));
			ipcService = ProxyChannel.toService(client.getChannel(TestChannelId), { context: 'Super Context' });
		});

		teardown(function () {
			disposables.clear();
		});

		test('call extra context', async function () {
			const r = await ipcService.context();
			return assert.strictEqual(r, 'Super Context');
		});
	});

	suite('one to one (proxy, event buffering)', function () {

		test('service events are eagerly subscribed to and buffered by default', async function () {
			const disposables = store.add(new DisposableStore());
			const emitter = disposables.add(new Emitter<string>());
			const service = { onDidChange: emitter.event };

			const channel = ProxyChannel.fromService(service, disposables);
			assert.strictEqual(emitter.hasListeners(), true);

			emitter.fire('early');
			const received: string[] = [];
			disposables.add(channel.listen<string>(undefined, 'onDidChange')(msg => received.push(msg)));
			await timeout(0);
			assert.deepStrictEqual(received, ['early']);

			emitter.fire('late');
			assert.deepStrictEqual(received, ['early', 'late']);
		});

		test('unbuffered events do not change buffering for other service events', async function () {
			const disposables = store.add(new DisposableStore());
			const buffered = disposables.add(new Emitter<string>());
			const unbuffered = disposables.add(new Emitter<string>());
			const service = { onDidChange: buffered.event, onDidOutput: unbuffered.event };
			const channel = ProxyChannel.fromService(service, disposables, { unbufferedEvents: ['onDidOutput'] });
			const eagerSubscriptions = { buffered: buffered.hasListeners(), unbuffered: unbuffered.hasListeners() };

			buffered.fire('early');
			unbuffered.fire('early');
			const receivedBuffered: string[] = [];
			const receivedUnbuffered: string[] = [];
			disposables.add(channel.listen<string>(undefined, 'onDidChange')(msg => receivedBuffered.push(msg)));
			disposables.add(channel.listen<string>(undefined, 'onDidOutput')(msg => receivedUnbuffered.push(msg)));
			await timeout(0);
			buffered.fire('late');
			unbuffered.fire('late');
			disposables.dispose();

			assert.deepStrictEqual({
				eagerSubscriptions,
				receivedBuffered,
				receivedUnbuffered,
				remainingSubscriptions: { buffered: buffered.hasListeners(), unbuffered: unbuffered.hasListeners() }
			}, {
				eagerSubscriptions: { buffered: true, unbuffered: false },
				receivedBuffered: ['early', 'late'],
				receivedUnbuffered: ['late'],
				remainingSubscriptions: { buffered: false, unbuffered: false }
			});
		});
	});

	suite('one to many', function () {
		test('all clients get pinged', async function () {
			const service = store.add(new TestService());
			const channel = new TestChannel(service);
			const server = store.add(new TestIPCServer());
			server.registerChannel('channel', channel);

			let client1GotPinged = false;
			const client1 = store.add(server.createConnection('client1'));
			const ipcService1 = new TestChannelClient(client1.getChannel('channel'));
			store.add(ipcService1.onPong(() => client1GotPinged = true));

			let client2GotPinged = false;
			const client2 = store.add(server.createConnection('client2'));
			const ipcService2 = new TestChannelClient(client2.getChannel('channel'));
			store.add(ipcService2.onPong(() => client2GotPinged = true));

			await timeout(1);
			service.ping('hello');

			await timeout(1);
			assert(client1GotPinged, 'client 1 got pinged');
			assert(client2GotPinged, 'client 2 got pinged');
		});

		test('server gets pings from all clients (broadcast channel)', async function () {
			const server = store.add(new TestIPCServer());

			const client1 = server.createConnection('client1');
			const clientService1 = store.add(new TestService());
			const clientChannel1 = new TestChannel(clientService1);
			client1.registerChannel('channel', clientChannel1);

			const pings: string[] = [];
			const channel = server.getChannel('channel', () => true);
			const service = new TestChannelClient(channel);
			store.add(service.onPong(msg => pings.push(msg)));

			await timeout(1);
			clientService1.ping('hello 1');

			await timeout(1);
			assert.deepStrictEqual(pings, ['hello 1']);

			const client2 = server.createConnection('client2');
			const clientService2 = store.add(new TestService());
			const clientChannel2 = new TestChannel(clientService2);
			client2.registerChannel('channel', clientChannel2);

			await timeout(1);
			clientService2.ping('hello 2');

			await timeout(1);
			assert.deepStrictEqual(pings, ['hello 1', 'hello 2']);

			client1.dispose();
			clientService1.ping('hello 1');

			await timeout(1);
			assert.deepStrictEqual(pings, ['hello 1', 'hello 2']);

			await timeout(1);
			clientService2.ping('hello again 2');

			await timeout(1);
			assert.deepStrictEqual(pings, ['hello 1', 'hello 2', 'hello again 2']);

			client2.dispose();
		});
	});
});
