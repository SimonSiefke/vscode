/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { IChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { ExtensionType } from '../../../extensions/common/extensions.js';
import { IProductService } from '../../../product/common/productService.js';
import { IAllowedExtensionsService, ILocalExtension } from '../../common/extensionManagement.js';
import { ExtensionManagementChannelClient } from '../../common/extensionManagementIpc.js';

suite('ExtensionManagementChannelClient', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	class TestChannel implements IChannel {
		readonly calls: { command: string; arg: unknown; result: DeferredPromise<unknown> }[] = [];
		readonly onDidInstallExtensions = disposables.add(new Emitter<unknown>());

		call<T>(command: string, arg?: unknown): Promise<T> {
			const result = new DeferredPromise<unknown>();
			this.calls.push({ command, arg, result });
			return result.p as Promise<T>;
		}

		listen<T>(event: string): Event<T> {
			return event === 'onDidInstallExtensions' ? this.onDidInstallExtensions.event as Event<T> : Event.None;
		}

		callsOf(command: string) {
			return this.calls.filter(call => call.command === command);
		}
	}

	function createClient(channel: IChannel): ExtensionManagementChannelClient {
		const productService = { quality: 'stable' } as IProductService;
		const allowedExtensionsService = { isAllowed: () => true } as unknown as IAllowedExtensionsService;
		return disposables.add(new ExtensionManagementChannelClient(channel, productService, allowedExtensionsService));
	}

	function localExtension(id: string): ILocalExtension {
		return { identifier: { id }, location: URI.file(`/extensions/${id}`), manifest: { name: id, publisher: 'pub', version: '1.0.0', engines: { vscode: '*' } } } as unknown as ILocalExtension;
	}

	test('concurrent getInstalled calls with the same arguments share one request', async () => {
		const channel = new TestChannel();
		const client = createClient(channel);

		const first = client.getInstalled(ExtensionType.User);
		const second = client.getInstalled(ExtensionType.User);
		const other = client.getInstalled(ExtensionType.System);

		assert.strictEqual(channel.callsOf('getInstalled').length, 2);
		channel.callsOf('getInstalled')[0].result.complete(JSON.parse(JSON.stringify([localExtension('a')])));
		channel.callsOf('getInstalled')[1].result.complete([]);

		const [firstResult, secondResult] = await Promise.all([first, second]);
		assert.deepStrictEqual(firstResult.map(e => e.identifier.id), ['a']);
		assert.notStrictEqual(firstResult, secondResult);
		assert.notStrictEqual(firstResult[0], secondResult[0]);
		assert.notStrictEqual(firstResult[0].identifier, secondResult[0].identifier);
		assert.notStrictEqual(firstResult[0].manifest, secondResult[0].manifest);
		assert.notStrictEqual(firstResult[0].manifest.engines, secondResult[0].manifest.engines);
		assert.deepStrictEqual(firstResult, secondResult);
		assert.ok(firstResult[0].location instanceof URI);
		assert.deepStrictEqual(await other, []);

		// completed requests are not reused
		const third = client.getInstalled(ExtensionType.User);
		assert.strictEqual(channel.callsOf('getInstalled').length, 3);
		channel.callsOf('getInstalled')[2].result.complete([]);
		await third;
	});

	test('a request that changes installed extensions is not merged with an earlier getInstalled', async () => {
		const channel = new TestChannel();
		const client = createClient(channel);

		const before = client.getInstalled();
		const uninstall = client.uninstall(localExtension('a'));
		const after = client.getInstalled();

		assert.strictEqual(channel.callsOf('getInstalled').length, 2);
		for (const call of channel.calls) {
			call.result.complete(call.command === 'getInstalled' ? [] : undefined);
		}
		await Promise.all([before, uninstall, after]);
	});

	test('a completed mutation ends sharing even without an event', async () => {
		const channel = new TestChannel();
		const client = createClient(channel);

		const copy = client.copyExtensions(URI.file('/from'), URI.file('/to'));
		const during = client.getInstalled();
		channel.callsOf('copyExtensions')[0].result.complete(undefined);
		await copy;
		const after = client.getInstalled();

		assert.strictEqual(channel.callsOf('getInstalled').length, 2);
		channel.callsOf('getInstalled')[0].result.complete([]);
		await during;
		const shared = client.getInstalled();
		assert.strictEqual(channel.callsOf('getInstalled').length, 2);
		channel.callsOf('getInstalled')[1].result.complete([]);
		await Promise.all([after, shared]);
	});

	test('an install event ends sharing of earlier getInstalled requests', async () => {
		const channel = new TestChannel();
		const client = createClient(channel);

		const before = client.getInstalled();
		channel.onDidInstallExtensions.fire([]);
		const after = client.getInstalled();

		assert.strictEqual(channel.callsOf('getInstalled').length, 2);
		channel.callsOf('getInstalled').forEach(call => call.result.complete([]));
		await Promise.all([before, after]);
	});

	test('read-only requests keep sharing', async () => {
		const channel = new TestChannel();
		const client = createClient(channel);

		const first = client.getInstalled();
		const manifest = client.getExtensionsControlManifest();
		const second = client.getInstalled();

		assert.strictEqual(channel.callsOf('getInstalled').length, 1);
		for (const call of channel.calls) {
			call.result.complete(call.command === 'getInstalled' ? [] : { malicious: [], deprecated: {}, search: [], autoUpdate: {} });
		}
		await Promise.all([first, second, manifest]);
	});

	test('a failed shared request can be retried', async () => {
		const channel = new TestChannel();
		const client = createClient(channel);

		const first = client.getInstalled();
		const second = client.getInstalled();
		const error = new Error('Failed to scan extensions');
		const rejected = Promise.all([assert.rejects(first, error), assert.rejects(second, error)]);
		channel.callsOf('getInstalled')[0].result.error(error);
		await rejected;

		const retry = client.getInstalled();
		assert.strictEqual(channel.callsOf('getInstalled').length, 2);
		channel.callsOf('getInstalled')[1].result.complete([]);
		assert.deepStrictEqual(await retry, []);
	});
});
