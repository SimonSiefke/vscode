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
import { BufferReader, BufferWriter, ChannelClient, ChannelServer, ClientConnectionEvent, deserialize, getDelayedChannel, IChannel, IMessagePassingProtocol, IPCClient, IPCServer, IServerChannel, IStructuredCloneMessagePassingProtocol, ProxyChannel, serialize, StructuredCloneMessage, toStructuredCloneBytes } from '../../common/ipc.js';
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

class TestIPCClient extends IPCClient<string> {

	private readonly _onDidDisconnect = new Emitter<void>();
	readonly onDidDisconnect = this._onDidDisconnect.event;

	constructor(protocol: IMessagePassingProtocol, id: string) {
		super(protocol, id);
	}

	override dispose(): void {
		this._onDidDisconnect.fire();
		super.dispose();
	}
}

class TestIPCServer extends IPCServer<string> {

	private readonly onDidClientConnect: Emitter<ClientConnectionEvent>;

	constructor() {
		const onDidClientConnect = new Emitter<ClientConnectionEvent>();
		super(onDidClientConnect.event);
		this.onDidClientConnect = onDidClientConnect;
	}

	createConnection(id: string): IPCClient<string> {
		const [pc, ps] = createProtocolPair();
		const client = new TestIPCClient(pc, id);

		this.onDidClientConnect.fire({
			protocol: ps,
			onDidClientDisconnect: client.onDidDisconnect
		});

		return client;
	}
}

class StructuredCloneQueueProtocol implements IStructuredCloneMessagePassingProtocol {

	readonly structuredClone = true;

	private readonly _onMessage = new Emitter<StructuredCloneMessage>();
	readonly onMessage = this._onMessage.event;
	other!: StructuredCloneQueueProtocol;
	readonly sent: StructuredCloneMessage[] = [];

	send(message: StructuredCloneMessage): void {
		this.sent.push(message);
		// Clone synchronously like Electron IPC and message ports do, so that a value
		// that cannot be cloned throws here, and deliver asynchronously
		const clone = structuredClone(message);
		queueMicrotask(() => this.other._onMessage.fire(clone));
	}

	dispose(): void {
		this._onMessage.dispose();
	}
}

function createStructuredCloneProtocolPair(): [StructuredCloneQueueProtocol, StructuredCloneQueueProtocol] {
	const one = new StructuredCloneQueueProtocol();
	const other = new StructuredCloneQueueProtocol();
	one.other = other;
	other.other = one;

	return [one, other];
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

		test('channel server receives event subscription arguments', async function () {
			const subscriptionArguments: { recursive: boolean }[] = [];
			const server = store.add(new TestIPCServer());
			server.registerChannel('subscriptions', {
				call: () => Promise.reject(new Error('not implemented')),
				listen: (_ctx, _event, arg: { recursive: boolean }) => {
					subscriptionArguments.push(arg);
					return Event.None;
				}
			});
			const client = store.add(server.createConnection('client1'));
			store.add(client.getChannel('subscriptions').listen('onDidChange', { recursive: true })(() => { }));
			await timeout(0);

			assert.deepStrictEqual(subscriptionArguments, [{ recursive: true }]);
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

		test('decodes tags and variable-length integers without slicing the buffer', () => {
			const input = [undefined, [0, 127, 128, 16384, -1], VSBuffer.fromByteArray([42]), 255];
			const writer = store.add(new BufferWriter());
			serialize(writer, input);

			let slices = 0;
			const reader = new class extends BufferReader {
				override read(bytes: number): VSBuffer {
					slices++;
					return super.read(bytes);
				}
			}(writer.buffer);

			assert.deepStrictEqual({ value: deserialize(reader), slices }, { value: input, slices: 1 });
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

	test('ProxyChannel.withOverrides replaces some members and forwards the others', async function () {
		const onDidChange = store.add(new Emitter<string>());
		const service = new class {
			readonly onDidChange = onDidChange.event;
			private readonly prefix = 'service:';
			greet(name: string) { return Promise.resolve(this.prefix + name); }
			count(values: unknown[]) { return Promise.resolve(values.length); }
		};
		const view = ProxyChannel.withOverrides(service, {
			count: (values: string) => service.count(values.split(','))
		});

		assert.strictEqual(await view.greet('a'), 'service:a', 'methods stay bound to the service');
		assert.strictEqual(await (view.count as unknown as (values: string) => Promise<number>)('1,2,3'), 3);
		assert.strictEqual(view.greet, view.greet, 'bound methods are cached');

		const channel = ProxyChannel.fromService(view, store.add(new DisposableStore()), { enableMarshalling: false });
		const events: string[] = [];
		store.add(channel.listen<string>(undefined, 'onDidChange')(e => events.push(e)));
		onDidChange.fire('changed');
		await timeout(0); // buffered service events flush after a timeout
		assert.deepStrictEqual(events, ['changed']);
		assert.strictEqual(await channel.call(undefined, 'count', ['4,5']), 2);
	});

	suite('structured clone protocol', function () {

		interface IStructuredCloneTestService {
			readonly onPong: Event<{ readonly message: string }>;
			ping(message: string): void;
			call(command: string, arg: unknown): Promise<unknown>;
		}

		function createChannel(): IServerChannel<string> & { service: IStructuredCloneTestService; neverCompleteToken?: CancellationToken } {
			const onPong = store.add(new Emitter<{ readonly message: string }>());
			const channel = {
				service: {
					onPong: onPong.event,
					ping: (message: string) => onPong.fire({ message }),
					call: async () => undefined
				},
				neverCompleteToken: undefined as CancellationToken | undefined,
				call(ctx: string, command: string, arg: any, token: CancellationToken): Promise<any> {
					switch (command) {
						case 'context': return Promise.resolve(ctx);
						case 'echo': return Promise.resolve(arg);
						// the handler converts what it receives, for example a URI string to a URI
						case 'basename': return Promise.resolve(URI.parse(arg).path.split('/').pop());
						case 'byteLength': return Promise.resolve((arg as Uint8Array).byteLength);
						case 'error': return Promise.reject(new Error(arg));
						case 'notCloneable': return Promise.resolve({ fn: () => { } });
						case 'neverComplete': {
							channel.neverCompleteToken = token;
							return new Promise(() => { });
						}
					}
					return Promise.reject(new Error('not implemented'));
				},
				listen(_: string, event: string): Event<any> {
					if (event === 'onPong') {
						return onPong.event;
					}
					throw new Error('not implemented');
				}
			};
			return channel;
		}

		function createConnection() {
			const [clientProtocol, serverProtocol] = createStructuredCloneProtocolPair();
			store.add(clientProtocol);
			store.add(serverProtocol);
			const onDidConnect = store.add(new Emitter<ClientConnectionEvent<IStructuredCloneMessagePassingProtocol>>());
			const onDidClientDisconnect = store.add(new Emitter<void>());
			const server = store.add(new IPCServer<string>(onDidConnect.event));
			const channel = createChannel();
			server.registerChannel(TestChannelId, channel);
			onDidConnect.fire({ protocol: serverProtocol, onDidClientDisconnect: onDidClientDisconnect.event });
			const client = store.add(new IPCClient<string>(clientProtocol, 'client1'));
			const clientChannel = client.getChannel(TestChannelId);
			return { clientProtocol, serverProtocol, channel, clientChannel, disconnect: () => onDidClientDisconnect.fire() };
		}

		test('call success and connection context', async function () {
			const { clientChannel } = createConnection();

			assert.strictEqual(await clientChannel.call('context'), 'client1');
			assert.deepStrictEqual(await clientChannel.call('echo', { a: [1, 'two', null], b: { c: true } }), { a: [1, 'two', null], b: { c: true } });
		});

		test('sends messages as they are, without encoding or copying them', async function () {
			const { clientProtocol, serverProtocol, clientChannel } = createConnection();
			const arg = { resource: 'file:///a/b.txt', nested: [{ bytes: new Uint8Array([1, 2]) }] };

			const result = await clientChannel.call('echo', arg);

			const request = clientProtocol.sent.find(([header]) => (header as unknown[])[3] === 'echo')!;
			assert.strictEqual(request[1], arg);
			const response = serverProtocol.sent.find(([header]) => (header as unknown[])[0] === 201 /* ResponseType.PromiseSuccess */)!;
			assert.ok(response[1] !== arg, 'the server sends the clone it received');
			assert.ok((result as typeof arg).nested[0].bytes instanceof Uint8Array);
			assert.deepStrictEqual(result, arg);
		});

		test('the caller and the handler convert values such as URIs', async function () {
			const { clientChannel } = createConnection();

			assert.strictEqual(await clientChannel.call('basename', URI.file('/folder/file.txt').toString()), 'file.txt');
		});

		test('bytes round trip as Uint8Array', async function () {
			const { clientChannel } = createConnection();

			assert.strictEqual(await clientChannel.call('byteLength', toStructuredCloneBytes(new Uint8Array(10).subarray(2, 5))), 3);
			const echoed = await clientChannel.call<Uint8Array>('echo', new Uint8Array([1, 2, 3]));
			assert.ok(echoed instanceof Uint8Array);
			assert.deepStrictEqual([...echoed], [1, 2, 3]);
		});

		test('call error', async function () {
			const { clientChannel } = createConnection();

			await assert.rejects(clientChannel.call('error', 'nice error'), (error: Error) => error.message === 'nice error');
		});

		test('an argument that cannot be cloned rejects the call', async function () {
			const { clientChannel } = createConnection();
			await clientChannel.call('context'); // initialized

			await assert.rejects(clientChannel.call('echo', { fn: () => { } }), (error: Error) => error.name === 'DataCloneError');
			assert.strictEqual(await clientChannel.call('context'), 'client1', 'the connection still works');
		});

		test('a result that cannot be cloned rejects the call', async function () {
			const { clientChannel } = createConnection();

			await assert.rejects(clientChannel.call('notCloneable'), (error: Error) => error.name === 'DataCloneError');
		});

		test('cancel call', async function () {
			const { clientChannel, channel } = createConnection();
			await clientChannel.call('context'); // initialized
			const cts = new CancellationTokenSource();

			const result = clientChannel.call('neverComplete', undefined, cts.token);
			await timeout(0);
			cts.cancel();
			cts.dispose();

			await assert.rejects(result, (error: Error) => error.name === 'Canceled');
			await timeout(0);
			assert.strictEqual(channel.neverCompleteToken?.isCancellationRequested, true);
		});

		test('listen to events', async function () {
			const { clientChannel, channel } = createConnection();
			const messages: unknown[] = [];

			const listener = clientChannel.listen<{ message: string }>('onPong')(e => messages.push(e));
			await timeout(0);
			channel.service.ping('hello');
			await timeout(0);
			listener.dispose();
			channel.service.ping('not received');
			await timeout(0);

			assert.deepStrictEqual(messages, [{ message: 'hello' }]);
		});
	});

	test('toStructuredCloneBytes copies views into a buffer of their own', function () {
		const exact = new Uint8Array([1, 2, 3]);
		assert.strictEqual(toStructuredCloneBytes(exact), exact);

		const view = new Uint8Array(1024).subarray(10, 13);
		const bytes = toStructuredCloneBytes(view);
		assert.notStrictEqual(bytes, view);
		assert.strictEqual(bytes.buffer.byteLength, 3);
		assert.strictEqual(structuredClone(bytes).buffer.byteLength, 3);
	});
});
