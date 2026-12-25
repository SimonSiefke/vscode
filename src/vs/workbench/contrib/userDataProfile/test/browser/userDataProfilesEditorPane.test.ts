/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { SplitView } from '../../../../../base/browser/ui/splitview/splitview.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { TestColorTheme, TestThemeService } from '../../../../../platform/theme/test/common/testThemeService.js';
import { TestEditorGroupView, workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { profilesSashBorder, UserDataProfilesEditor } from '../../browser/userDataProfilesEditor.js';

suite('UserDataProfilesEditor - Pane', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('releases the split view when the editor pane is disposed', () => {
		const dispose = sinon.spy(SplitView.prototype, 'dispose');
		store.add(toDisposable(() => dispose.restore()));
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IThemeService, new TestThemeService(new TestColorTheme({ [profilesSashBorder]: '#ff0000' })));
		const editor = instantiationService.createInstance(UserDataProfilesEditor, new TestEditorGroupView(0));
		editor.create(document.createElement('div'));

		const disposedBefore = dispose.callCount;
		editor.dispose();

		assert.deepStrictEqual({ disposedBefore, disposedAfter: dispose.callCount }, { disposedBefore: 0, disposedAfter: 1 });
	});
});
