/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'assert';
import { ExtHostFileSystemEventService, FileSystemEventDispatcher } from '../../common/extHostFileSystemEventService.js';
import { ExtHostContext, IMainContext, MainContext, MainThreadCommandsShape, MainThreadFileSystemEventServiceShape } from '../../common/extHost.protocol.js';
import { NullLogService } from '../../../../platform/log/common/log.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { ExtHostFileSystemInfo } from '../../common/extHostFileSystemInfo.js';
import { URI } from '../../../../base/common/uri.js';
import { FileSystemProviderCapabilities } from '../../../../platform/files/common/files.js';
import { IExtHostWorkspace } from '../../common/extHostWorkspace.js';
import { RelativePattern } from '../../common/extHostTypes.js';
import { nullExtensionDescription } from '../../../services/extensions/common/extensions.js';
import { RPCMessagePort } from '../../../services/extensions/common/rpcMessagePort.js';
import { StructuredCloneRPCProtocol as RPCProtocol } from '../../../services/extensions/common/structuredCloneRPCProtocol.js';
import { IStructuredCloneMessage } from '../../../../base/parts/ipc/common/ipc.js';
import { mock } from '../../../../base/test/common/mock.js';

suite('ExtHostFileSystemEventService', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	/** Recognizes empty replies in both native framing formats. */
	function isEmptyReply(message: unknown): boolean {
		if (ArrayBuffer.isView(message)) {
			return false;
		}
		const { header } = message as IStructuredCloneMessage;
		return (typeof header === 'number' ? header & 31 : (header as number[])[0]) === 7;
	}

	/** Exercises native framing, batching and snapshots through both real RPC peers. */
	function createRPCPair() {
		const replies: unknown[] = [];
		const clientPort = disposables.add(new RPCMessagePort(message => {
			const snapshot = structuredClone(message);
			queueMicrotask(() => serverPort.acceptMessage(snapshot));
		}));
		const serverPort = disposables.add(new RPCMessagePort(message => {
			replies.push(...(Array.isArray(message) ? message : [message]));
			const snapshot = structuredClone(message);
			queueMicrotask(() => clientPort.acceptMessage(snapshot));
		}));
		const client = disposables.add(new RPCProtocol(clientPort));
		const server = disposables.add(new RPCProtocol(serverPort));
		return { client, server, replies };
	}

	test('watcher registration and disposal use ordered notifications without empty replies', async () => {
		const { client, server, replies } = createRPCPair();
		const calls: string[] = [];
		server.set(MainContext.MainThreadFileSystemEventService, new class extends mock<MainThreadFileSystemEventServiceShape>() {
			override async $watch(): Promise<void> { calls.push('watch'); }
			override $unwatch(): void { calls.push('unwatch'); }
		});
		server.set(MainContext.MainThreadCommands, new class extends mock<MainThreadCommandsShape>() {
			override async $getCommands(): Promise<string[]> { return []; }
		});
		const commands = client.getProxy(MainContext.MainThreadCommands);
		await commands.$getCommands();
		replies.length = 0;
		const service = new ExtHostFileSystemEventService(client, disposables.add(new NullLogService()), undefined!);
		const workspace = new class extends mock<IExtHostWorkspace>() {
			override getWorkspaceFolder() { return undefined; }
		};
		const watcher = disposables.add(service.createFileSystemWatcher(workspace, undefined!, new ExtHostFileSystemInfo(), nullExtensionDescription, new RelativePattern(URI.file('/outside-workspace'), '*.ts'), {}));
		watcher.dispose();
		await commands.$getCommands();
		const emptyReplies = replies.filter(isEmptyReply).length;
		assert.deepStrictEqual({ calls, emptyReplies }, { calls: ['watch', 'unwatch'], emptyReplies: 0 });
	});

	test('provider metadata and file notifications retain snapshots before a subsequent RPC barrier', async () => {
		const { client, server, replies } = createRPCPair();
		const info = new ExtHostFileSystemInfo();
		const service = new ExtHostFileSystemEventService(protocol, disposables.add(new NullLogService()), undefined!);
		server.set(ExtHostContext.ExtHostFileSystemInfo, info);
		server.set(ExtHostContext.ExtHostFileSystemEventService, service);
		server.set(MainContext.MainThreadCommands, new class extends mock<MainThreadCommandsShape>() {
			override async $getCommands(): Promise<string[]> { return []; }
		});
		const workspace = new class extends mock<IExtHostWorkspace>() {
			override getWorkspaceFolder() { return { uri: URI.file('/workspace'), name: 'test', index: 0 }; }
		};
		const watcher = disposables.add(service.createFileSystemWatcher(workspace, undefined!, info, nullExtensionDescription, '**/*.ts', {}));
		const created: string[] = [];
		disposables.add(watcher.onDidCreate(uri => created.push(uri.path)));
		const commands = client.getProxy(MainContext.MainThreadCommands);
		await commands.$getCommands(); // Establish liveness before notification traffic.
		replies.length = 0;
		client.getProxy(ExtHostContext.ExtHostFileSystemInfo).$acceptProviderInfos(URI.file('/'), FileSystemProviderCapabilities.FileReadWrite);
		const events = { created: [URI.file('/workspace/before.ts')], changed: [], deleted: [] };
		client.getProxy(ExtHostContext.ExtHostFileSystemEventService).$onFileEvent(events);
		events.created.push(URI.file('/workspace/after.ts'));
		await commands.$getCommands();
		const emptyReplies = replies.filter(isEmptyReply).length;
		assert.deepStrictEqual({ capabilities: info.getCapabilities('file'), created, emptyReplies }, {
			capabilities: FileSystemProviderCapabilities.FileReadWrite,
			created: ['/workspace/before.ts'],
			emptyReplies: 0
		});
	});

	const protocol: IMainContext = {
		getProxy: () => { return undefined!; },
		set: undefined!,
		dispose: undefined!,
		assertRegistered: undefined!,
		drain: undefined!
	};

	const protocolWithProxy: IMainContext = {
		getProxy: () => ({ $watch() { }, $unwatch() { }, dispose() { } }) as never,
		set: undefined!,
		dispose: undefined!,
		assertRegistered: undefined!,
		drain: undefined!
	};

	test('FileSystemWatcher ignore events properties are reversed #26851', function () {

		const fileSystemInfo = new ExtHostFileSystemInfo();

		const watcher1 = new ExtHostFileSystemEventService(protocol, new NullLogService(), undefined!).createFileSystemWatcher(undefined!, undefined!, fileSystemInfo, undefined!, '**/somethingInteresting', {});
		assert.strictEqual(watcher1.ignoreChangeEvents, false);
		assert.strictEqual(watcher1.ignoreCreateEvents, false);
		assert.strictEqual(watcher1.ignoreDeleteEvents, false);
		watcher1.dispose();

		const watcher2 = new ExtHostFileSystemEventService(protocol, new NullLogService(), undefined!).createFileSystemWatcher(undefined!, undefined!, fileSystemInfo, undefined!, '**/somethingBoring', { ignoreCreateEvents: true, ignoreChangeEvents: true, ignoreDeleteEvents: true });
		assert.strictEqual(watcher2.ignoreChangeEvents, true);
		assert.strictEqual(watcher2.ignoreCreateEvents, true);
		assert.strictEqual(watcher2.ignoreDeleteEvents, true);
		watcher2.dispose();
	});

	test('FileSystemWatcher matches case-insensitively via pre-lowercasing', function () {
		const fileSystemInfo = new ExtHostFileSystemInfo();
		// Default: no PathCaseSensitive capability → ignoreCase=true for string patterns

		const workspace: Pick<IExtHostWorkspace, 'getWorkspaceFolder'> = {
			getWorkspaceFolder: () => ({ uri: URI.file('/workspace'), name: 'test', index: 0 })
		};

		const service = new ExtHostFileSystemEventService(protocol, new NullLogService(), undefined!);
		const watcher = service.createFileSystemWatcher(workspace as IExtHostWorkspace, undefined!, fileSystemInfo, undefined!, '**/*.TXT', {});

		const created: URI[] = [];
		const sub = watcher.onDidCreate(uri => created.push(uri));

		// lowercase path should match uppercase pattern on case-insensitive fs
		service.$onFileEvent({
			session: undefined,
			created: [URI.file('/workspace/file.txt')],
			changed: [],
			deleted: []
		});

		assert.strictEqual(created.length, 1);

		sub.dispose();
		watcher.dispose();
	});

	test('FileSystemWatcher matches case-sensitively when PathCaseSensitive', function () {
		const fileSystemInfo = new ExtHostFileSystemInfo();
		fileSystemInfo.$acceptProviderInfos(URI.file('/'), FileSystemProviderCapabilities.PathCaseSensitive);

		const workspace: Pick<IExtHostWorkspace, 'getWorkspaceFolder'> = {
			getWorkspaceFolder: () => ({ uri: URI.file('/workspace'), name: 'test', index: 0 })
		};

		const service = new ExtHostFileSystemEventService(protocol, new NullLogService(), undefined!);
		const watcher = service.createFileSystemWatcher(workspace as IExtHostWorkspace, undefined!, fileSystemInfo, undefined!, '**/*.TXT', {});

		const created: URI[] = [];
		const sub = watcher.onDidCreate(uri => created.push(uri));

		// lowercase path should NOT match uppercase pattern on case-sensitive fs
		service.$onFileEvent({
			session: undefined,
			created: [URI.file('/workspace/file.txt')],
			changed: [],
			deleted: []
		});

		assert.strictEqual(created.length, 0);

		// uppercase path SHOULD match
		service.$onFileEvent({
			session: undefined,
			created: [URI.file('/workspace/file.TXT')],
			changed: [],
			deleted: []
		});

		assert.strictEqual(created.length, 1);

		sub.dispose();
		watcher.dispose();
	});

	for (const caseSensitive of [true, false]) {
		test(`relative watcher preserves event path casing on a case-${caseSensitive ? 'sensitive' : 'insensitive'} filesystem`, () => {
			const fileSystemInfo = new ExtHostFileSystemInfo();
			fileSystemInfo.$acceptProviderInfos(URI.file('/'), caseSensitive ? FileSystemProviderCapabilities.PathCaseSensitive : FileSystemProviderCapabilities.FileReadWrite);
			const workspace: Pick<IExtHostWorkspace, 'getWorkspaceFolder'> = { getWorkspaceFolder: () => undefined };
			const service = new ExtHostFileSystemEventService(protocolWithProxy, new NullLogService(), undefined!);
			const watcher = disposables.add(service.createFileSystemWatcher(workspace as IExtHostWorkspace, undefined!, fileSystemInfo, nullExtensionDescription, new RelativePattern('/Workspace', '*.TXT'), {}));
			const created: string[] = [];
			disposables.add(watcher.onDidCreate(uri => created.push(uri.path)));

			const mixed = URI.file('/Workspace/Mixed.TXT');
			const upper = URI.file('/WORKSPACE/UPPER.TXT');
			const lowerExtension = URI.file('/Workspace/file.txt');
			service.$onFileEvent({ session: undefined, created: [mixed, upper, lowerExtension], changed: [], deleted: [] });

			assert.deepStrictEqual(created, caseSensitive ? [mixed.path] : [mixed.path, upper.path, lowerExtension.path]);
		});
	}

	test('dispatch visits only the exact file and its ancestor bases', () => {
		const dispatcher = new FileSystemEventDispatcher();
		const calls: string[] = [];
		for (const path of ['/', '/src', '/src/a.ts', '/src/b.ts', '/src/a', '/other']) {
			disposables.add(dispatcher.subscribe(new RelativePattern(path, '*'), ['changed'], () => calls.push(path)));
		}

		dispatcher.dispatch({ session: undefined, created: [], changed: [URI.file('/src/a.ts')], deleted: [] });
		assert.deepStrictEqual(calls, ['/', '/src', '/src/a.ts']);
	});

	test('dispatch prunes unrelated bases for a literal double dot without losing non-normalized bases', () => {
		const dispatcher = new FileSystemEventDispatcher();
		const calls: string[] = [];
		for (const base of ['/src/nested', '/unrelated', '/src/./nested']) {
			disposables.add(dispatcher.subscribe(new RelativePattern(base, '*.ts'), ['changed'], () => calls.push(base)));
		}

		dispatcher.dispatch({ session: undefined, created: [], changed: [URI.file('/src/nested/report..v1.ts')], deleted: [] });
		assert.deepStrictEqual(calls, ['/src/nested', '/src/./nested']);
	});

	test('dispatch stops reading changed paths when the last interested watcher is disposed', () => {
		const service = new ExtHostFileSystemEventService(protocol, new NullLogService(), undefined!);
		const info = new ExtHostFileSystemInfo();
		disposables.add(service.createFileSystemWatcher(undefined!, undefined!, info, undefined!, '**/*.ts', { ignoreChangeEvents: true }));
		const interested = disposables.add(service.createFileSystemWatcher(undefined!, undefined!, info, undefined!, '**/*.ts', {}));
		const dispatch = () => {
			let pathRead = false;
			service.$onFileEvent({
				session: undefined, created: [], deleted: [],
				changed: [{ ...URI.file('/note.txt').toJSON(), get path() { pathRead = true; return '/note.txt'; } }]
			});
			return pathRead;
		};

		const before = dispatch();
		interested.dispose();
		assert.deepStrictEqual([before, dispatch()], [true, false]);
	});

	for (const { name, base, path } of [
		{ name: 'watcher base', base: '/other/../src', path: '/src/nested/file.ts' },
		{ name: 'event path', base: '/src', path: '/other/../src/nested/file.ts' },
	]) {
		test(`dispatch routes changes with '..' in the ${name}`, () => {
			const dispatcher = new FileSystemEventDispatcher();
			const changed: string[] = [];
			disposables.add(dispatcher.subscribe(new RelativePattern(base, '**/*.ts'), ['changed'], (_session, batch) => {
				changed.push(...batch.changed.map(event => event.uri.path));
			}));

			dispatcher.dispatch({ session: undefined, created: [], changed: [URI.file(path)], deleted: [] });
			assert.deepStrictEqual(changed, [path]);
		});
	}

	test('routes a batch to overlapping watcher bases in registration order', () => {
		const service = new ExtHostFileSystemEventService(protocolWithProxy, new NullLogService(), undefined!);
		const workspace: Pick<IExtHostWorkspace, 'getWorkspaceFolder'> = { getWorkspaceFolder: () => undefined };
		const fileSystemInfo = new ExtHostFileSystemInfo();
		const calls: string[] = [];
		const watch = (base: string, label: string) => {
			const watcher = disposables.add(service.createFileSystemWatcher(workspace as IExtHostWorkspace, undefined!, fileSystemInfo, nullExtensionDescription, new RelativePattern(base, '*'), {}));
			disposables.add(watcher.onDidChange(uri => calls.push(`${label}: ${uri.path}`)));
			return watcher;
		};
		const file = URI.file('/workspace/src/a.ts');
		const sibling = URI.file('/workspace/src/b.ts');
		const first = watch(file.fsPath, 'file');
		watch('/workspace/src/', 'folder');
		const later = watch('/workspace/src', 'disposed');
		disposables.add(first.onDidChange(() => later.dispose()));
		watch(file.fsPath, 'second file watcher');
		watch('/workspace/s', 'non-parent');

		service.$onFileEvent({ session: undefined, created: [], changed: [sibling, file], deleted: [] });

		assert.deepStrictEqual(calls, [
			'file: /workspace/src/a.ts',
			'folder: /workspace/src/b.ts',
			'folder: /workspace/src/a.ts',
			'second file watcher: /workspace/src/a.ts',
		]);
	});

});
