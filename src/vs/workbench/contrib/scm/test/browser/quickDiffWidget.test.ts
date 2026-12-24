/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Action } from '../../../../../base/common/actions.js';
import { Event } from '../../../../../base/common/event.js';
import { ImmortalReference } from '../../../../../base/common/lifecycle.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { EmbeddedDiffEditorWidget } from '../../../../../editor/browser/widget/diffEditor/embeddedDiffEditorWidget.js';
import { LineRange } from '../../../../../editor/common/core/ranges/lineRange.js';
import { LineRangeMapping } from '../../../../../editor/common/diff/rangeMapping.js';
import { createCodeEditorServices, instantiateTestCodeEditor } from '../../../../../editor/test/browser/testCodeEditor.js';
import { instantiateTextModel } from '../../../../../editor/test/common/testTextModel.js';
import { IMenu, IMenuService } from '../../../../../platform/actions/common/actions.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { IQuickDiffModelService, QuickDiffModel } from '../../browser/quickDiffModel.js';
import { QuickDiffEditorController, QuickDiffPickerViewItem } from '../../browser/quickDiffWidget.js';
import { IQuickDiffService, QuickDiffChange } from '../../common/quickDiff.js';

suite('QuickDiffWidget', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('disposes the actions of the previous change when another change is shown', () => {
		const instantiationService = createCodeEditorServices(store, new ServiceCollection(
			[IMenuService, upcastPartial<IMenuService>({ createMenu: () => upcastPartial<IMenu>({ getActions: () => [], dispose: () => { } }) })],
			[IQuickDiffService, upcastPartial<IQuickDiffService>({})],
			[IQuickDiffModelService, upcastPartial<IQuickDiffModelService>({ createQuickDiffModelReference: () => new ImmortalReference(quickDiffModel) })]
		));
		instantiationService.stubInstance(EmbeddedDiffEditorWidget, { dispose: () => { } });
		instantiationService.stubInstance(QuickDiffPickerViewItem, { render: () => { }, dispose: () => { } });

		const model = store.add(instantiateTextModel(instantiationService, 'one\ntwo\nthree'));
		const addition = (line: number): QuickDiffChange => ({
			providerId: 'primary', original: model.uri, modified: model.uri,
			change: { originalStartLineNumber: line - 1, originalEndLineNumber: 0, modifiedStartLineNumber: line, modifiedEndLineNumber: line },
			change2: new LineRangeMapping(LineRange.ofLength(line, 0), LineRange.ofLength(line, 1))
		});
		const quickDiffModel = upcastPartial<QuickDiffModel>({
			onDidChange: Event.None,
			originalTextModels: [],
			changes: [addition(1), addition(3)],
			quickDiffChanges: new Map([['primary', [0, 1]]]),
			findNextClosestChange: () => 0
		});

		const editor = store.add(instantiateTestCodeEditor(instantiationService, model));
		const controller = editor.registerAndInstantiateContribution(QuickDiffEditorController.ID, QuickDiffEditorController);
		const shown = new Set<Action>();
		const counts: number[] = [];
		/* eslint-disable local/code-no-bracket-notation-for-identifiers -- Inspect the widget's actions without exposing test-only API. */
		const countLive = () => [...shown].filter(action => !action['_store'].isDisposed).length;
		for (let i = 0; i < 3; i++) {
			controller.next();
			controller['widget']!['_actionbarWidget']!.viewItems.forEach(item => shown.add(item.action as Action));
			counts.push(countLive());
		}
		/* eslint-enable local/code-no-bracket-notation-for-identifiers */
		controller.close();
		counts.push(countLive());

		assert.deepStrictEqual(counts, [3, 3, 3, 0]);
	});
});
