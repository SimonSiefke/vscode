/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../base/common/event.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestEditorGroupView, workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { UserDataProfilesEditor, UserDataProfilesEditorInput } from '../../browser/userDataProfilesEditor.js';
import { AbstractUserDataProfileElement, UserDataProfilesEditorModel } from '../../browser/userDataProfilesEditorModel.js';

suite('UserDataProfilesEditor', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('listens to the profiles model once when the pane is used again', async () => {
		let listenerCount = 0;
		const onDidChange = store.add(new Emitter<AbstractUserDataProfileElement | undefined>({
			onDidAddListener: () => listenerCount++,
			onWillRemoveListener: () => listenerCount--,
		}));
		const model = new class extends mock<UserDataProfilesEditorModel>() {
			override readonly onDidChange = onDidChange.event;
			override get profiles() { return []; }
			override async getTemplates() { return []; }
		};
		const input = new class extends mock<UserDataProfilesEditorInput>() {
			override async resolve() { return model; }
		};
		const editor = store.add(workbenchInstantiationService(undefined, store).createInstance(UserDataProfilesEditor, new TestEditorGroupView(0)));

		const listenerCounts: number[] = [];
		for (let i = 0; i < 3; i++) {
			await editor.setInput(input, undefined, {}, CancellationToken.None);
			listenerCounts.push(listenerCount);
			editor.clearInput();
		}
		editor.dispose();
		listenerCounts.push(listenerCount);

		assert.deepStrictEqual(listenerCounts, [1, 1, 1, 0]);
	});
});
