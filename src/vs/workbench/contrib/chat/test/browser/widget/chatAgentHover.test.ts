/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../../base/common/async.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ExtensionIdentifier } from '../../../../../../platform/extensions/common/extensions.js';
import { IExtension, IExtensionsWorkbenchService } from '../../../../extensions/common/extensions.js';
import { ChatAgentHover } from '../../../browser/widget/chatAgentHover.js';
import { IChatAgentData, IChatAgentNameService, IChatAgentService } from '../../../common/participants/chatAgents.js';

suite('ChatAgentHover', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createHover() {
		const lookups: DeferredPromise<IExtension[]>[] = [];
		const chatAgentService = new class extends mock<IChatAgentService>() {
			override getAgent(id: string): IChatAgentData {
				return new class extends mock<IChatAgentData>() {
					override readonly id = id;
					override readonly name = id;
					override readonly metadata = {};
					override readonly extensionId = new ExtensionIdentifier(`publisher.${id}`);
				};
			}
		};
		const extensionsWorkbenchService = new class extends mock<IExtensionsWorkbenchService>() {
			override getExtensions(): Promise<IExtension[]> {
				const lookup = new DeferredPromise<IExtension[]>();
				lookups.push(lookup);
				return lookup.p;
			}
		};
		const chatAgentNameService = new class extends mock<IChatAgentNameService>() {
			override getAgentNameRestriction(): boolean {
				return true;
			}
		};
		const hover = store.add(new ChatAgentHover(chatAgentService, extensionsWorkbenchService, chatAgentNameService));
		return { hover, lookups };
	}

	const verifiedExtension = new class extends mock<IExtension>() {
		override readonly publisherDomain = { link: 'https://example.com', verified: true };
	};

	test('removes the extension lookup when it completes', async () => {
		const { hover, lookups } = createHover();
		const registrations = Reflect.get(Reflect.get(hover, '_store'), '_toDispose') as ReadonlySet<unknown>;
		const before = registrations.size;

		for (let i = 0; i < 2; i++) {
			hover.setAgent('agent');
			await lookups[i].complete([verifiedExtension]);
		}

		assert.deepStrictEqual({
			registrations: registrations.size - before,
			verified: hover.domNode.classList.contains('verifiedPublisher')
		}, { registrations: 0, verified: true });
	});

	test('ignores the extension of the previous agent', async () => {
		const { hover, lookups } = createHover();

		hover.setAgent('first');
		hover.setAgent('second');
		await lookups[0].complete([verifiedExtension]);
		assert.strictEqual(hover.domNode.classList.contains('verifiedPublisher'), false);

		await lookups[1].complete([verifiedExtension]);
		assert.strictEqual(hover.domNode.classList.contains('verifiedPublisher'), true);
	});
});
