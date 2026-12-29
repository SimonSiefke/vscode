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
import { MarshalledId } from '../../../../common/marshallingIds.js';
import { isEqual } from '../../../../common/resources.js';
import { URI } from '../../../../common/uri.js';
import { BufferReader, BufferWriter, ChannelClient, ChannelServer, ClientConnectionEvent, deserialize, getDelayedChannel, IChannel, IMessagePassingProtocol, IPCClient, IPCServer, IServerChannel, IStructuredCloneMessage, IStructuredCloneMessagePassingProtocol, IPCLogger, ProxyChannel, RequestInitiator, serialize } from '../../common/ipc.js';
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

class StructuredCloneQueueProtocol implements IStructuredCloneMessagePassingProtocol {

	readonly type = 'structuredClone';
	private buffering = true;
	private messages: IStructuredCloneMessage[] = [];
	private readonly _onMessage = new Emitter<IStructuredCloneMessage>({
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
	lastSent: IStructuredCloneMessage | undefined;

	send(message: IStructuredCloneMessage): void {
		this.lastSent = message;
		this.other.receive(structuredClone(message));
	}

	private receive(message: IStructuredCloneMessage): void {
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

	test('structured clone protocol preserves native cloneable values', async function () {
		const [clientProtocol, serverProtocol] = createStructuredCloneProtocolPair();
		const channelDisposables = store.add(new DisposableStore());
		const server = store.add(new ChannelServer(serverProtocol, 'ctx'));
		server.registerChannel('echo', ProxyChannel.fromService({
			echo: (value: unknown) => value
		}, channelDisposables));
		const client = store.add(new ChannelClient(clientProtocol));
		const service = ProxyChannel.toService<{ echo(value: unknown): Promise<unknown> }>(client.getChannel('echo'));
		const cycle: { value: string; self?: unknown } = { value: 'cycle' };
		cycle.self = cycle;
		const input = {
			regexp: /structured/gi,
			bytes: Uint8Array.from([1, 2, 3]),
			map: new Map([['answer', 42]]),
			cycle
		};

		const result = await service.echo(input) as typeof input;

		assert.deepStrictEqual({
			headerIsArray: Array.isArray(clientProtocol.lastSent?.header),
			messageIsBuffer: clientProtocol.lastSent instanceof VSBuffer,
			regexp: result.regexp.toString(),
			bytesIsUint8Array: result.bytes instanceof Uint8Array,
			bytes: [...result.bytes],
			map: result.map.get('answer'),
			cycle: result.cycle.self === result.cycle
		}, {
			headerIsArray: true,
			messageIsBuffer: false,
			regexp: '/structured/gi',
			bytesIsUint8Array: true,
			bytes: [1, 2, 3],
			map: 42,
			cycle: true
		});
	});


	test('structured clone proxies revive shared values in requests and replies', async () => {
		const [clientProtocol, serverProtocol] = createStructuredCloneProtocolPair();
		const channelDisposables = store.add(new DisposableStore());
		const server = store.add(new ChannelServer(serverProtocol, 'ctx'));
		const createGraph = () => {
			const uri = URI.file('/proxy-graph');
			const regexp = { $mid: MarshalledId.Regexp, source: 'proxy', flags: 'gi' };
			const date = { $mid: MarshalledId.Date, source: '2026-01-01T00:00:00.000Z' };
			return { uri, regexp, date, aliases: [uri, regexp, date] };
		};
		const checkGraph = (value: unknown) => {
			const graph = value as { uri: URI; regexp: RegExp; date: Date; aliases: unknown[] };
			assert.deepStrictEqual({
				uri: graph.uri instanceof URI, regexp: graph.regexp instanceof RegExp, date: graph.date instanceof Date,
				aliases: graph.aliases.map((entry, i) => entry === [graph.uri, graph.regexp, graph.date][i])
			}, { uri: true, regexp: true, date: true, aliases: [true, true, true] });
		};
		server.registerChannel('echo', ProxyChannel.fromService({
			echo(value: unknown, uri: URI) { checkGraph(value); assert.strictEqual((value as { uri: URI }).uri, uri); return createGraph(); }
		}, channelDisposables));
		const client = store.add(new ChannelClient(clientProtocol));
		const service = ProxyChannel.toService<{ echo(value: unknown, uri: URI): Promise<unknown> }>(client.getChannel('echo'));
		const request = createGraph();

		checkGraph(await service.echo(request, request.uri));
	});


	test('structured clone proxies preserve the existing argument revival depth budget', async () => {
		const [clientProtocol, serverProtocol] = createStructuredCloneProtocolPair();
		const channelDisposables = store.add(new DisposableStore());
		const server = store.add(new ChannelServer(serverProtocol, 'ctx'));
		server.registerChannel('depth', ProxyChannel.fromService({
			check(value: unknown, depth: number) {
				for (let i = 0; i < depth; i++) {
					value = (value as { child: unknown }).child;
				}
				return value instanceof URI;
			}
		}, channelDisposables));
		const client = store.add(new ChannelClient(clientProtocol));
		const service = ProxyChannel.toService<{ check(value: unknown, depth: number): Promise<boolean> }>(client.getChannel('depth'));
		const result: boolean[] = [];
		for (const depth of [200, 201]) {
			let value: object = URI.file('/boundary');
			for (let i = 0; i < depth; i++) {
				value = { child: value };
			}
			result.push(await service.check(value, depth));
		}
		assert.deepStrictEqual(result, [true, false]);
	});

	for (const native of [false, true]) {
		test(`logs ${native ? 'unknown native' : 'measured byte'} channel sizes`, async () => {
			const lengths: (number | undefined)[] = [];
			const trace: string[] = [];
			const logger = {
				logIncoming: (length: number | undefined, _id: number, _initiator: RequestInitiator, description: string) => { lengths.push(length); trace.push('in ' + description); },
				logOutgoing: (length: number | undefined, _id: number, _initiator: RequestInitiator, description: string) => { lengths.push(length); trace.push('out ' + description); }
			};
			const [clientProtocol, serverProtocol] = native ? createStructuredCloneProtocolPair() : createProtocolPair();
			const server = store.add(new ChannelServer(serverProtocol, 'ctx', logger));
			server.registerChannel('echo', { call: async (_ctx, _command, arg) => arg, listen: () => Event.None });
			const client = store.add(new ChannelClient(clientProtocol, logger));

			assert.strictEqual(await client.getChannel('echo').call('echo', 'nonempty'), 'nonempty');
			// Buffered initialization arrives before the client's logger is assigned.
			assert.deepStrictEqual(trace, ['out init', 'in req: echo.echo', 'out req: echo.echo', 'in reply:', 'out reply:']);
			assert.ok(lengths.every(length => native ? length === undefined : typeof length === 'number' && length > 0));
		});
	}

	test('channel logger distinguishes unknown totals from measured zero', () => {
		const messages: string[] = [];
		const logger = new IPCLogger('out', 'in', (...args) => messages.push(String(args[0])));
		logger.logOutgoing(18, 1, RequestInitiator.LocalSide, 'known');
		logger.logOutgoing(undefined, 2, RequestInitiator.LocalSide, 'unknown');
		logger.logOutgoing(8, 3, RequestInitiator.LocalSide, 'later');
		logger.logIncoming(0, 1, RequestInitiator.LocalSide, 'zero');
		assert.deepStrictEqual(messages.map(message => /\[ *([^\]]+)\]%c\[len: *([^\]]+)\]/.exec(message)?.slice(1)), [
			['18', '18'], ['unknown', 'unknown'], ['unknown', '8'], ['0', '0']
		]);
	});

	suite('structured clone marshalling', () => {
		let server: ChannelServer;
		let client: ChannelClient;

		setup(() => {
			const [clientProtocol, serverProtocol] = createStructuredCloneProtocolPair();
			server = store.add(new ChannelServer(serverProtocol, 'ctx'));
			client = store.add(new ChannelClient(clientProtocol));
			server.registerChannel('echo', {
				call: async (_ctx, _command, arg) => arg,
				listen: () => Event.None
			});
		});

		test('bidirectional clients dispatch structured frames', async () => {
			const [one, two] = createStructuredCloneProtocolPair();
			const first = store.add(new IPCClient(one, 'first'));
			const second = store.add(new IPCClient(two, 'second'));
			const echo: IServerChannel = { call: async (_ctx, _command, arg) => arg, listen: () => Event.None };
			first.registerChannel('echo', echo);
			second.registerChannel('echo', echo);
			const values = [{ side: 'first', values: [1, 2, 3] }, { side: 'second', value: { enabled: true } }];
			const result = await Promise.all([
				first.getChannel('echo').call('echo', values[0]),
				second.getChannel('echo').call('echo', values[1])
			]);
			assert.deepStrictEqual(result, values);
			const bytes = await first.getChannel('echo').call<VSBuffer>('echo', VSBuffer.fromString('bidirectional bytes'));
			assert.ok(bytes instanceof VSBuffer);
			assert.strictEqual(bytes.toString(), 'bidirectional bytes');
		});

		for (const role of ['client', 'server']) {
			test(`${role} ignores payloads addressed to the other channel role`, () => {
				const messages = store.add(new Emitter<IStructuredCloneMessage>());
				const protocol: IStructuredCloneMessagePassingProtocol = { type: 'structuredClone', onMessage: messages.event, send: () => { } };
				store.add(role === 'client' ? new ChannelClient(protocol) : new ChannelServer(protocol, 'test'));
				let reads = 0;
				let body: unknown = '{}';
				messages.fire({
					header: role === 'client' ? [100, 0, 'unused', 'unused'] : [201, 0],
					get body() { reads++; return body; },
					set body(value: unknown) { body = value; }
				});
				assert.strictEqual(reads, 0);
			});
		}

		test('omits local callbacks from object payloads', async () => {
			const [clientProtocol, serverProtocol] = createStructuredCloneProtocolPair();
			const echoServer = store.add(new ChannelServer(serverProtocol, 'ctx'));
			echoServer.registerChannel('echo', { call: async (_ctx, _command, arg) => arg, listen: () => Event.None });
			const echoClient = store.add(new ChannelClient(clientProtocol));
			const input = { executable: 'shell', waitOnExit: () => 'Press any key', optional: undefined };

			const result = await echoClient.getChannel('echo').call('echo', input);

			assert.deepStrictEqual(result, { executable: 'shell', optional: undefined });
			assert.strictEqual(typeof clientProtocol.lastSent?.body, 'object');
			assert.strictEqual(input.waitOnExit(), 'Press any key');
		});

		test('serializes class instances containing local callbacks', async () => {
			class Workspace {
				readonly id = 'workspace';
				readonly folders = [URI.file('/workspace')];
				readonly onDidChange = () => { };
			}
			const result = await client.getChannel('echo').call('echo', new Workspace());
			assert.deepStrictEqual(result, { id: 'workspace', folders: [URI.file('/workspace').toJSON()] });
		});

		test('mixed object payloads preserve buffer aliases and ordinary buffer properties', async () => {
			const buffer = VSBuffer.fromString('shared');
			const input = { buffers: [buffer, buffer], ordinary: { buffer: 'ordinary' } };
			const result = await client.getChannel('echo').call<typeof input>('echo', input);

			assert.ok(result.buffers[0] instanceof VSBuffer);
			assert.strictEqual(result.buffers[0], result.buffers[1]);
			assert.strictEqual(result.buffers[0].toString(), 'shared');
			assert.deepStrictEqual(result.ordinary, input.ordinary);
			assert.strictEqual(input.buffers[0], buffer);
		});

		test('preserves numeric buffer metadata alongside VSBuffer values', async () => {
			const input = { reference: { $$vscode_buffer: 0 }, buffer: VSBuffer.fromString('real') };
			const result = await client.getChannel('echo').call<typeof input>('echo', input);

			assert.deepStrictEqual(result.reference, input.reference);
			assert.ok(result.buffer instanceof VSBuffer);
			assert.strictEqual(result.buffer.toString(), 'real');
		});

		test('omits local callbacks when native binary data requires the graph path', async () => {
			const input = { bytes: Uint8Array.from([1, 2, 3]), callback: () => { } };
			const result = await client.getChannel('echo').call('echo', input);
			assert.deepStrictEqual(result, { bytes: input.bytes });
		});

		test('preserves aliases in acyclic object graphs', async () => {
			const shared = { value: 42 };
			const result = await client.getChannel('echo').call<{ first: object; second: object }>('echo', { first: shared, second: shared });
			assert.strictEqual(result.first, result.second);
		});

		test('falls back for bigint, non-finite numbers and negative zero', async () => {
			const input = { large: 12345678901234567890n, nan: NaN, positive: Infinity, negative: -Infinity, zero: -0 };
			const result = await client.getChannel('echo').call<typeof input>('echo', input);
			assert.deepStrictEqual({
				large: result.large.toString(),
				largeType: typeof result.large,
				nan: Number.isNaN(result.nan),
				positive: result.positive === Infinity,
				negative: result.negative === -Infinity,
				negativeZero: Object.is(result.zero, -0)
			}, {
				large: input.large.toString(),
				largeType: 'bigint',
				nan: true,
				positive: true,
				negative: true,
				negativeZero: true
			});
		});

		test('bulk DTOs preserve nested object graphs', async () => {
			const shared = { theme: 'dark' };
			const input = Object.fromEntries(Array.from({ length: 64 }, (_, index) => [`setting${index}`, { value: index, metadata: shared }]));
			const result = await client.getChannel('echo').call('echo', input);
			assert.deepStrictEqual(result, JSON.parse(JSON.stringify(input)));
		});

		test('bulk URI arrays retain URI marshalling', async () => {
			const input = Array.from({ length: 64 }, (_, index) => URI.file(`/workspace/file${index}`));
			const result = await client.getChannel('echo').call('echo', input);
			assert.deepStrictEqual(result, input.map(uri => uri.toJSON()));
		});

		test('bulk objects with native binary properties retain the graph path', async () => {
			const input = { values: Object.fromEntries(Array.from({ length: 64 }, (_, index) => [`setting${index}`, index])), buffer: VSBuffer.fromString('bulk') };
			const argument = { ...input.values, buffer: input.buffer };
			const result = await client.getChannel('echo').call<typeof argument>('echo', argument);
			assert.deepStrictEqual({ values: Object.keys(result).length, isVSBuffer: result.buffer instanceof VSBuffer, text: result.buffer.toString() }, {
				values: 65, isVSBuffer: true, text: 'bulk'
			});
		});

		test('bulk objects with nested cycles fall back to the graph path', async () => {
			const input = { ...Object.fromEntries(Array.from({ length: 64 }, (_, index) => [`setting${index}`, index])), nested: {} as { self?: object } };
			input.nested.self = input;
			const result = await client.getChannel('echo').call<typeof input>('echo', input);
			assert.strictEqual(result.nested.self, result);
		});

		test('bulk sparse arrays retain their holes', async () => {
			const input = Array.from({ length: 64 }, (_, index) => index);
			delete input[10];
			const result = await client.getChannel('echo').call<typeof input>('echo', input);
			assert.deepStrictEqual(result, input);
		});

		test('bulk arrays retain named binary properties', async () => {
			const input = Object.assign(Array.from({ length: 64 }, (_, index) => index), { extra: VSBuffer.fromString('extra') });
			const result = await client.getChannel('echo').call<typeof input>('echo', input);
			assert.deepStrictEqual({ values: [...result], extra: result.extra.toString() }, { values: [...input], extra: 'extra' });
		});

		test('copies own enumerable properties without invoking prototype setters', async () => {
			const input: { constructor: VSBuffer; toString: VSBuffer; __proto__: { buffer: VSBuffer } } = Object.assign(Object.create(null), {
				constructor: VSBuffer.fromString('constructor'),
				toString: VSBuffer.fromString('toString')
			});
			Object.defineProperty(input, '__proto__', { value: { buffer: VSBuffer.fromString('prototype') }, enumerable: true });
			Object.defineProperty(input, 'hidden', { value: () => { } });
			Object.defineProperty(input, Symbol('hidden'), { value: () => { }, enumerable: true });

			const result = await client.getChannel('echo').call<typeof input>('echo', input);

			assert.deepStrictEqual({
				keys: Object.keys(result),
				prototype: Object.getPrototypeOf(result),
				ownPrototype: Object.hasOwn(result, '__proto__'),
				buffer: result.__proto__.buffer.toString(),
				constructor: result.constructor.toString(),
				toString: result.toString.toString()
			}, {
				keys: ['constructor', 'toString', '__proto__'],
				prototype: Object.prototype,
				ownPrototype: true,
				buffer: 'prototype',
				constructor: 'constructor',
				toString: 'toString'
			});
		});

		test('preserves sparse arrays and enumerable array properties', async () => {
			const input: VSBuffer[] & { extra?: VSBuffer } = new Array(6);
			input[2] = VSBuffer.fromString('array');
			input.extra = input[2];
			Object.defineProperty(input, '__proto__', { value: input[2], enumerable: true });
			Object.freeze(input);

			const result = await client.getChannel('echo').call<typeof input>('echo', input);

			assert.deepStrictEqual({
				length: result.length,
				keys: Object.keys(result),
				text: result[2].toString(),
				extraAlias: result.extra === result[2],
				prototypeAlias: Object.getOwnPropertyDescriptor(result, '__proto__')?.value === result[2],
				prototype: Object.getPrototypeOf(result)
			}, {
				length: 6, keys: ['2', 'extra', '__proto__'], text: 'array',
				extraAlias: true, prototypeAlias: true, prototype: Array.prototype
			});
		});

		for (const size of [31, 32, 33, 64]) {
			for (const kind of ['object', 'array', 'nested'] as const) {
				test(`reads ${kind} accessors once at ${size} keys`, async () => {
					let reads = 0;
					const values = Array.from({ length: size }, () => 0);
					const input = kind === 'array' ? values : Object.fromEntries(values.map((value, index) => [String(index), value]));
					Object.defineProperty(input, String(size - 1), { enumerable: true, get: () => ++reads });
					const data = kind === 'nested' ? { nested: input } : input;
					await client.getChannel('echo').call('echo', data);
					assert.strictEqual(reads, 1);
				});
			}
		}

		test('reads enumerable getters once without mutating frozen input', async () => {
			let reads = 0;
			const buffer = VSBuffer.fromString('getter');
			const input = Object.freeze({
				get value() {
					reads++;
					return buffer;
				},
				alias: buffer
			});

			const result = await client.getChannel('echo').call<typeof input>('echo', input);

			assert.deepStrictEqual({ reads, text: result.value.toString(), alias: result.value === result.alias }, {
				reads: 1, text: 'getter', alias: true
			});
		});

		test('reads sibling properties in native structured clone order', async () => {
			const input = {
				nested: {
					get value() {
						input.later = 2;
						return 1;
					}
				},
				later: 1
			};
			const expected = structuredClone(input);
			input.later = 1;

			const result = await client.getChannel('echo').call<typeof input>('echo', input);

			assert.deepStrictEqual(result, expected);
		});

		const getterMutationCases: { name: string; createInput: () => object }[] = [
			{
				name: 'omits own properties deleted by an earlier nested getter',
				createInput: () => {
					const input: { nested: { readonly value: number }; later?: number } = {
						nested: {
							get value() {
								delete input.later;
								return 1;
							}
						},
						later: 2
					};
					return input;
				}
			},
			{
				name: 'does not replace a deleted own property with an inherited value',
				createInput: () => {
					const input: { nested: { readonly value: number }; later?: number } = {
						nested: {
							get value() {
								delete input.later;
								Object.setPrototypeOf(input, { later: 99 });
								return 1;
							}
						},
						later: 2
					};
					return input;
				}
			},
			{
				name: 'preserves holes created when a nested getter shrinks an array',
				createInput: () => {
					const input = [{
						get value() {
							input.length = 1;
							return 1;
						}
					}, 2, 3];
					return input;
				}
			},
			{
				name: 'retains initially enumerable keys when a getter makes them non-enumerable',
				createInput: () => {
					const input = {
						nested: {
							get value() {
								Object.defineProperty(input, 'later', { enumerable: false });
								return 1;
							}
						},
						later: 2
					};
					return input;
				}
			},
			{
				name: 'snapshots map entries before getters mutate the map',
				createInput: () => {
					const input = new Map<string, number | { readonly value: number }>();
					input.set('nested', {
						get value() {
							input.delete('later');
							input.set('added', 3);
							return 1;
						}
					});
					input.set('later', 2);
					return input;
				}
			},
			{
				name: 'snapshots set entries before getters mutate the set',
				createInput: () => {
					const input = new Set<number | { readonly value: number }>();
					input.add({
						get value() {
							input.delete(2);
							input.add(3);
							return 1;
						}
					});
					input.add(2);
					return input;
				}
			},
			{
				name: 'ignores Symbol.toStringTag getters on plain objects',
				createInput: () => Object.defineProperty({ value: 1 }, Symbol.toStringTag, {
					get: () => {
						throw new Error('Symbol.toStringTag must not be read');
					}
				})
			},
			{
				name: 'ignores Symbol.toStringTag getters on null-prototype objects',
				createInput: () => Object.defineProperty(Object.assign(Object.create(null), { value: 1 }), Symbol.toStringTag, {
					get: () => {
						throw new Error('Symbol.toStringTag must not be read');
					}
				})
			},
			{
				name: 'uses map entries without invoking an overridden iterator',
				createInput: () => {
					const input = new Map([['real', 1]]);
					Object.defineProperty(input, Symbol.iterator, { value: () => new Map([['fake', 2]]).entries() });
					return input;
				}
			},
			{
				name: 'uses set entries without invoking an overridden iterator',
				createInput: () => {
					const input = new Set([1]);
					Object.defineProperty(input, Symbol.iterator, { value: () => new Set([2]).values() });
					return input;
				}
			}
		];

		for (const { name, createInput } of getterMutationCases) {
			test(name, async () => {
				const expected = structuredClone(createInput());
				const result = await client.getChannel('echo').call<object>('echo', createInput());
				assert.deepStrictEqual(result, expected);
			});
		}

		test('preserves cycles through map keys, sets and arrays', async () => {
			const buffer = VSBuffer.fromString('graph');
			const input = { map: new Map<object, object>(), set: new Set<object>(), array: [] as object[], buffer };
			input.map.set(input, input.set);
			input.map.set(buffer, input.array);
			input.set.add(input);
			input.set.add(buffer);
			input.array.push(input.map, input, buffer);
			Object.freeze(input);

			const result = await client.getChannel('echo').call<typeof input>('echo', input);

			assert.deepStrictEqual({
				mapKey: result.map.get(result) === result.set,
				bufferKey: result.map.get(result.buffer) === result.array,
				setCycle: result.set.has(result),
				setBuffer: result.set.has(result.buffer),
				arrayCycle: result.array[0] === result.map && result.array[1] === result && result.array[2] === result.buffer,
				text: result.buffer.toString()
			}, { mapKey: true, bufferKey: true, setCycle: true, setBuffer: true, arrayCycle: true, text: 'graph' });
		});

		test('proxy calls revive nested URI arguments and results', async () => {
			const uri = URI.parse('file:///folder/test%20file?query#fragment');
			const channelDisposables = store.add(new DisposableStore());
			server.registerChannel('uris', ProxyChannel.fromService({
				open: (openables: { folderUri: URI }[]) => {
					assert.ok(openables[0].folderUri instanceof URI);
					assert.strictEqual(openables[0].folderUri.toString(), uri.toString());
					return { resource: openables[0].folderUri };
				}
			}, channelDisposables));
			const service = ProxyChannel.toService<{ open(openables: { folderUri: URI }[]): Promise<{ resource: URI }> }>(client.getChannel('uris'));
			const input = [{ folderUri: uri }];

			const result = await service.open(input);

			assert.deepStrictEqual({
				isURI: result.resource instanceof URI,
				uri: result.resource.toString(),
				inputUnchanged: input[0].folderUri === uri
			}, { isURI: true, uri: uri.toString(), inputUnchanged: true });
		});

		test('VSBuffer arguments and responses retain their methods', async () => {
			const channelDisposables = store.add(new DisposableStore());
			server.registerChannel('buffers', ProxyChannel.fromService({
				readClipboardBuffer: () => VSBuffer.fromString('clipboard'),
				writeClipboardBuffer: (value: VSBuffer) => value.toString()
			}, channelDisposables));
			const service = ProxyChannel.toService<{
				readClipboardBuffer(): Promise<VSBuffer>;
				writeClipboardBuffer(value: VSBuffer): Promise<string>;
			}>(client.getChannel('buffers'));

			const buffer = await service.readClipboardBuffer();
			const text = await service.writeClipboardBuffer(buffer);

			assert.deepStrictEqual({ isVSBuffer: buffer instanceof VSBuffer, text: buffer.toString(), written: text }, {
				isVSBuffer: true, text: 'clipboard', written: 'clipboard'
			});
		});

		test('nested buffers preserve cycles, aliases and native binary values', async () => {
			const buffer = VSBuffer.wrap(Uint8Array.from([0, 97, 98, 99, 0]).subarray(1, 4));
			const ordinary = { buffer: buffer.buffer, byteLength: buffer.byteLength };
			const input = {
				buffer,
				array: [buffer],
				map: new Map([[buffer, buffer]]),
				set: new Set([buffer]),
				bytes: buffer.buffer,
				ordinary,
				cycle: {} as { self?: unknown; buffer?: VSBuffer }
			};
			input.cycle.self = input.cycle;
			input.cycle.buffer = buffer;

			const result = await client.getChannel('echo').call<typeof input>('echo', input);

			assert.deepStrictEqual({
				isVSBuffer: result.buffer instanceof VSBuffer,
				text: result.buffer.toString(),
				length: result.buffer.byteLength,
				arrayAlias: result.array[0] === result.buffer,
				mapAlias: result.map.get(result.buffer) === result.buffer,
				setAlias: result.set.has(result.buffer),
				cycle: result.cycle.self === result.cycle,
				cycleAlias: result.cycle.buffer === result.buffer,
				bytesAreNative: result.bytes instanceof Uint8Array,
				bytes: [...result.bytes],
				ordinaryIsVSBuffer: result.ordinary instanceof VSBuffer,
				ordinaryBytes: [...result.ordinary.buffer],
				inputUnchanged: input.array[0] === buffer && input.cycle.buffer === buffer && input.ordinary === ordinary
			}, {
				isVSBuffer: true, text: 'abc', length: 3,
				arrayAlias: true, mapAlias: true, setAlias: true, cycle: true, cycleAlias: true,
				bytesAreNative: true, bytes: [97, 98, 99], ordinaryIsVSBuffer: false, ordinaryBytes: [97, 98, 99],
				inputUnchanged: true
			});
		});

		test('events restore VSBuffer payloads and subscription arguments', async () => {
			const emitter = store.add(new Emitter<VSBuffer>());
			server.registerChannel('events', {
				call: async () => { throw new Error('not implemented'); },
				listen: <T>(_ctx: string, _event: string, arg?: VSBuffer): Event<T> => {
					assert.ok(arg instanceof VSBuffer);
					assert.strictEqual(arg.toString(), 'subscription');
					return emitter.event as Event<T>;
				}
			});
			const resultPromise = Event.toPromise(client.getChannel('events').listen<VSBuffer>('event', VSBuffer.fromString('subscription')));
			emitter.fire(VSBuffer.fromString('event'));

			const result = await resultPromise;

			assert.deepStrictEqual({ isVSBuffer: result instanceof VSBuffer, text: result.toString() }, { isVSBuffer: true, text: 'event' });
		});

		test('disabled URI marshalling still restores VSBuffer values', async () => {
			const uri = URI.file('/folder/file');
			const channelDisposables = store.add(new DisposableStore());
			server.registerChannel('raw', ProxyChannel.fromService({ echo: (value: unknown) => value }, channelDisposables, { disableMarshalling: true }));
			const service = ProxyChannel.toService<{ echo(value: unknown): Promise<{ uri: object; buffer: VSBuffer }> }>(client.getChannel('raw'), { disableMarshalling: true });

			const result = await service.echo({ uri, buffer: VSBuffer.fromString('raw') });

			assert.deepStrictEqual({
				uri: result.uri,
				isURI: result.uri instanceof URI,
				isVSBuffer: result.buffer instanceof VSBuffer,
				text: result.buffer.toString()
			}, { uri: uri.toJSON(), isURI: false, isVSBuffer: true, text: 'raw' });
		});

		test('connection contexts restore VSBuffer values', async () => {
			const [clientProtocol, serverProtocol] = createStructuredCloneProtocolPair();
			const connections = store.add(new Emitter<ClientConnectionEvent>());
			const ipcServer = store.add(new IPCServer<{ buffer: VSBuffer }>(connections.event));
			ipcServer.registerChannel('context', {
				call: async (ctx, _command, arg) => {
					assert.strictEqual(ctx.buffer.toString(), arg);
					return arg;
				},
				listen: () => Event.None
			});
			const ipcClient = store.add(new IPCClient(clientProtocol, { buffer: VSBuffer.fromString('context') }));
			connections.fire({ protocol: serverProtocol, onDidClientDisconnect: Event.None });

			assert.strictEqual(await ipcClient.getChannel('context').call('read', 'context'), 'context');
		});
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
});
