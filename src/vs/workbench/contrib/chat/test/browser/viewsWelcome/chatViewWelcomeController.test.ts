/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { ChatViewWelcomePart } from '../../../browser/viewsWelcome/chatViewWelcomeController.js';

suite('ChatViewWelcomePart', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function countRules(iconId: string): number {
		return [...mainWindow.document.styleSheets]
			.flatMap(sheet => [...sheet.cssRules])
			.filter(rule => rule.cssText.includes(iconId))
			.length;
	}

	test('adds the rule for an image icon only once', () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const content = { title: 'Title', message: 'Message', icon: URI.file('/icons/chat-session.svg') };
		const counts: number[] = [];
		for (let i = 0; i < 2; i++) {
			const part = instantiationService.createInstance(ChatViewWelcomePart, content, undefined);
			const icon = part.element.querySelector('.custom-icon');
			const iconId = [...icon!.classList].find(name => name.startsWith('chat-welcome-icon-'))!;
			counts.push(countRules(iconId));
			part.dispose();
		}

		assert.deepStrictEqual(counts, [1, 1]);
	});
});
