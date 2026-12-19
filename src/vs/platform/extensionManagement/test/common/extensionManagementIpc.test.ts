/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { IChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IProductService } from '../../../product/common/productService.js';
import { ExtensionType } from '../../../extensions/common/extensions.js';
import { IAllowedExtensionsService, ILocalExtension } from '../../common/extensionManagement.js';
import { ExtensionManagementChannelClient } from '../../common/extensionManagementIpc.js';

suite('ExtensionManagementChannelClient', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createClient() {
		const calls: { command: string; result: DeferredPromise<unknown> }[] = [];
		const onDidInstallExtensions = disposables.add(new Emitter<unknown>());
		const channel: IChannel = {
			call<T>(command: string): Promise<T> {
				const result = new DeferredPromise<unknown>();
				calls.push({ command, result });
				return result.p as Promise<T>;
			},
			listen<T>(event: string): Event<T> {
				return (event === 'onDidInstallExtensions' ? onDidInstallExtensions.event : Event.None) as Event<T>;
			}
		};
		const client = disposables.add(new ExtensionManagementChannelClient(channel, new class extends mock<IProductService>() { }(), new class extends mock<IAllowedExtensionsService>() { }()));
		return { client, calls, onDidInstallExtensions };
	}

	const extension = (id: string) => ({ identifier: { id }, location: URI.file(`/extensions/${id}`).toJSON(), manifest: { name: id } }) as unknown as ILocalExtension;

	test('calls of getInstalled with the same arguments share the call in flight', async () => {
		const { client, calls } = createClient();
		const profile = URI.file('/profile/extensions.json');

		const first = client.getInstalled(null, profile);
		const second = client.getInstalled(null, profile);
		const other = client.getInstalled(ExtensionType.User, profile);
		assert.deepStrictEqual(calls.map(call => call.command), ['getInstalled', 'getInstalled']);

		calls[0].result.complete([extension('a')]);
		calls[1].result.complete([]);
		const [firstResult, secondResult] = await Promise.all([first, second, other]);
		assert.deepStrictEqual(firstResult.map(e => e.identifier.id), ['a']);
		assert.deepStrictEqual(secondResult.map(e => e.identifier.id), ['a']);
		assert.notStrictEqual(firstResult[0], secondResult[0], 'each caller gets its own objects');
		assert.ok(URI.isUri(secondResult[0].location));

		// Done calls are not reused
		client.getInstalled(null, profile);
		assert.strictEqual(calls.length, 3);
		calls[2].result.complete([]);
	});

	test('a call of getInstalled does not share calls made before the installed extensions may have changed', async () => {
		const { client, calls, onDidInstallExtensions } = createClient();

		client.getInstalled();
		onDidInstallExtensions.fire([]);
		client.getInstalled();
		assert.strictEqual(calls.length, 2, 'an event of the service');

		const uninstall = client.uninstallExtensions([]);
		client.getInstalled();
		assert.strictEqual(calls.length, 4, 'while another call is under way');

		// The call made while uninstalling is still in flight
		calls[2].result.complete(undefined);
		await uninstall;
		client.getInstalled();
		assert.strictEqual(calls.length, 5, 'after another call');

		calls.forEach(call => call.result.complete([]));
	});
});
