/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ITreeNode } from '../../../../../base/browser/ui/tree/tree.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { MatchRenderer } from '../../browser/searchResultsView.js';
import { ISearchTreeMatch } from '../../browser/searchTreeModel/searchTreeCommon.js';
import { SearchView } from '../../browser/searchView.js';

suite('Search - MatchRenderer', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createMatch(text: string): ISearchTreeMatch {
		return {
			isReadonly: false,
			replaceString: '',
			preview: () => ({ before: 'before ', fullBefore: 'before ', inside: text, after: ' after' }),
			range: () => new Range(1, 1, 1, 1),
		} as Partial<ISearchTreeMatch> as ISearchTreeMatch;
	}

	test('a recycled row keeps its template and releases the previous match', () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IConfigurationService, new TestConfigurationService({ search: { showLineNumbers: false } }));
		const viewer = {};
		const searchView = { model: { isReplaceActive: () => false, replaceString: '' }, getControl: () => viewer } as Partial<SearchView> as SearchView;
		const renderer = store.add(instantiationService.createInstance(MatchRenderer, searchView));
		const template = renderer.renderTemplate(document.createElement('div'));
		// The toolbar only exposes a context setter, so record what the renderer sets.
		const contexts: unknown[] = [];
		Object.defineProperty(template.actions, 'context', { set: (context: unknown) => contexts.push(context) });
		try {
			const first = createMatch('first');
			const second = createMatch('second');
			const texts: (string | null)[] = [];
			for (const match of [first, second]) {
				const node = { element: match } as ITreeNode<ISearchTreeMatch, void>;
				renderer.renderElement(node, 0, template);
				texts.push(template.match.textContent);
				renderer.disposeElement(node, 0, template);
			}

			assert.deepStrictEqual({ texts, contexts }, {
				texts: ['first', 'second'],
				contexts: [{ viewer, element: first }, undefined, { viewer, element: second }, undefined],
			});
		} finally {
			renderer.disposeTemplate(template);
		}
	});
});
