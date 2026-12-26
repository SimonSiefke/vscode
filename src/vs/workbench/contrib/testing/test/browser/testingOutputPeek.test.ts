/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../../base/common/event.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IPeekViewService } from '../../../../../editor/contrib/peekView/browser/peekView.js';
import { withAsyncTestCodeEditor } from '../../../../../editor/test/browser/testCodeEditor.js';
import { IMenuService } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { getMenuChangeListenerCount } from '../../../../../platform/actions/test/common/menuChangeListenerDetector.js';
import { NullCommandService } from '../../../../../platform/commands/test/common/nullCommandService.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { MockKeybindingService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { TestingOutputPeekController } from '../../browser/testingOutputPeek.js';
import { TaskSubject } from '../../browser/testResultsView/testResultsSubject.js';
import { TestResultsViewContent } from '../../browser/testResultsView/testResultsViewContent.js';
import { Testing } from '../../common/constants.js';
import { MutableObservableValue } from '../../common/observableValue.js';
import { ITestingPeekOpener } from '../../common/testingPeekOpener.js';
import { ITestResult } from '../../common/testResult.js';
import { ITestResultService } from '../../common/testResultService.js';

suite('TestingOutputPeekController', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('disposes the title menu when the peek view is closed', async () => {
		const serviceCollection = new ServiceCollection(
			[IMenuService, store.add(new MenuService(NullCommandService, new MockKeybindingService(), store.add(new InMemoryStorageService())))],
			[IPeekViewService, upcastPartial<IPeekViewService>({ addExclusiveWidget: () => { } })],
			[ITestingPeekOpener, upcastPartial<ITestingPeekOpener>({ historyVisible: store.add(new MutableObservableValue<boolean>(false)) })],
			[ITestResultService, upcastPartial<ITestResultService>({ onResultsChanged: Event.None, onTestChanged: Event.None })],
			[IUriIdentityService, upcastPartial<IUriIdentityService>({})],
		);

		await withAsyncTestCodeEditor('', { serviceCollection }, async (editor, _viewModel, instantiationService) => {
			instantiationService.stubInstance(TestResultsViewContent, {
				onClose: Event.None,
				onDidChangeContentHeight: Event.None,
				onDidRequestReveal: Event.None,
				fillBody: () => { },
				reveal: async () => { },
				dispose: () => { },
			});
			const controller = editor.registerAndInstantiateContribution(Testing.OutputPeekContributionId, TestingOutputPeekController);
			const before = getMenuChangeListenerCount();

			await controller.showSubject(new TaskSubject(upcastPartial<ITestResult>({ id: 'result' }), 0));
			const opened = getMenuChangeListenerCount() - before;
			controller.removePeek();
			const closed = getMenuChangeListenerCount() - before;

			assert.deepStrictEqual({ opened, closed }, { opened: 1, closed: 0 });
		});
	});
});
