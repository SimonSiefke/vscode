/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { Dimension } from '../../../../../base/browser/dom.js';
import { SplitView } from '../../../../../base/browser/ui/splitview/splitview.js';
import { timeout } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Event } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { TestColorTheme, TestThemeService } from '../../../../../platform/theme/test/common/testThemeService.js';
import { IUserDataProfilesService } from '../../../../../platform/userDataProfile/common/userDataProfile.js';
import { ResourceLabels } from '../../../../browser/labels.js';
import { IWorkbenchExtensionManagementService } from '../../../../services/extensionManagement/common/extensionManagement.js';
import { TestEditorGroupView, TestWorkbenchExtensionManagementService, workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { profilesSashBorder, UserDataProfilesEditor, UserDataProfilesEditorInput } from '../../browser/userDataProfilesEditor.js';
import { UserDataProfileElement, UserDataProfilesEditorModel } from '../../browser/userDataProfilesEditorModel.js';

suite('UserDataProfilesEditor - Pane', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createEditor() {
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IThemeService, new TestThemeService(new TestColorTheme({ [profilesSashBorder]: '#ff0000' })));
		instantiationService.stub(IWorkbenchExtensionManagementService, new TestWorkbenchExtensionManagementService());
		const editor = instantiationService.createInstance(UserDataProfilesEditor, new TestEditorGroupView(0));
		editor.create(document.createElement('div'));
		return { editor, instantiationService };
	}

	test('releases the split view when the editor pane is disposed', () => {
		const dispose = sinon.spy(SplitView.prototype, 'dispose');
		store.add(toDisposable(() => dispose.restore()));
		const { editor } = createEditor();

		const disposedBefore = dispose.callCount;
		editor.dispose();

		assert.deepStrictEqual({ disposedBefore, disposedAfter: dispose.callCount }, { disposedBefore: 0, disposedAfter: 1 });
	});

	test('releases the labels of the profile contents when the editor pane is disposed', async () => {
		const dispose = sinon.spy(ResourceLabels.prototype, 'dispose');
		store.add(toDisposable(() => dispose.restore()));
		const { editor, instantiationService } = createEditor();
		const { defaultProfile } = instantiationService.get(IUserDataProfilesService);
		const profile = store.add(instantiationService.createInstance(UserDataProfileElement, defaultProfile, [[], []], [[], []]));
		const model = upcastPartial<UserDataProfilesEditorModel>({ profiles: [profile], onDidChange: Event.None, getTemplates: async () => [] });
		editor.layout(new Dimension(1000, 800)); // The rows only render in a list with a height
		await editor.setInput(upcastPartial<UserDataProfilesEditorInput>({ resolve: async () => model }), undefined, {}, CancellationToken.None);
		await timeout(0); // The rows of the profile load asynchronously

		const disposedBefore = dispose.callCount;
		editor.dispose();

		assert.deepStrictEqual({ disposedBefore, disposedAfter: dispose.callCount }, { disposedBefore: 0, disposedAfter: 1 });
	});
});
