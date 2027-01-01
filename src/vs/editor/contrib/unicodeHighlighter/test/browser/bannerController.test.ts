/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { addDisposableListener } from '../../../../../base/browser/dom.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { NullHoverService } from '../../../../../platform/hover/test/browser/nullHoverService.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IMarkdownRendererService } from '../../../../../platform/markdown/browser/markdownRenderer.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { ICodeEditor } from '../../../../browser/editorBrowser.js';
import { BannerController } from '../../browser/bannerController.js';

suite('BannerController', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('disposes the previous link and close button when the banner shows again or hides', () => {
		const events: string[] = [];
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IHoverService, NullHoverService);
		instantiationService.stub(IMarkdownRendererService, new class extends mock<IMarkdownRendererService>() { });
		instantiationService.stub(IOpenerService, new class extends mock<IOpenerService>() {
			override async open(resource: URI | string) {
				events.push(`open ${resource}`);
				return true;
			}
		});
		let banner: HTMLElement | null = null;
		const editor = new class extends mock<ICodeEditor>() {
			override setBanner(domNode: HTMLElement | null) { banner = domNode ?? banner; }
		};
		const controller = store.add(instantiationService.createInstance(BannerController, editor));
		const show = (id: string) => {
			controller.show({ id, icon: undefined, message: 'message', actions: [{ label: 'action', href: `command:${id}` }], onClose: () => events.push(`close ${id}`) });
			const link = banner!.querySelector<HTMLElement>('.message-actions-container a')!;
			const closeButton = banner!.querySelector<HTMLElement>('.action-container .action-label')!;
			// Keep the browser from following links that have no listener anymore.
			store.add(addDisposableListener(link, 'click', e => e.preventDefault()));
			return { link, closeButton };
		};

		const first = show('first');
		const second = show('second');
		first.link.click();
		first.closeButton.click();
		second.link.click();
		// Hides the banner, which disposes the close button from inside its own action.
		second.closeButton.click();
		second.link.click();
		second.closeButton.click();

		assert.deepStrictEqual(events, ['open command:second', 'close second']);
	});
});
