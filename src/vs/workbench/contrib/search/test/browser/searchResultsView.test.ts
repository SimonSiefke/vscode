/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ICompressedTreeNode } from '../../../../../base/browser/ui/tree/compressedObjectTreeModel.js';
import { ICompressibleTreeRenderer } from '../../../../../base/browser/ui/tree/objectTree.js';
import { ITreeNode, ITreeRenderer } from '../../../../../base/browser/ui/tree/tree.js';
import { Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { DEFAULT_LABELS_CONTAINER, ResourceLabels } from '../../../../browser/labels.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { FileMatchRenderer, FolderMatchRenderer, MatchRenderer } from '../../browser/searchResultsView.js';
import { ISearchTreeFileMatch, ISearchTreeFolderMatch, ISearchTreeMatch } from '../../browser/searchTreeModel/searchTreeCommon.js';
import { SearchView } from '../../browser/searchView.js';

suite('Search - result renderers', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createMatch(text: string): ISearchTreeMatch {
		return {
			isReadonly: false,
			replaceString: '',
			preview: () => ({ before: 'before ', fullBefore: 'before ', inside: text, after: ' after' }),
			range: () => new Range(1, 1, 1, 1),
		} as Partial<ISearchTreeMatch> as ISearchTreeMatch;
	}

	function createFileMatch(name: string): ISearchTreeFileMatch {
		return {
			resource: URI.file(`/${name}`),
			count: () => 1,
			hasOnlyReadOnlyMatches: () => false,
			onChange: Event.None,
		} as Partial<ISearchTreeFileMatch> as ISearchTreeFileMatch;
	}

	function createFolderMatch(): ISearchTreeFolderMatch {
		return {
			resource: null,
			name: () => 'folder',
			recursiveMatchCount: () => 1,
			hasOnlyReadOnlyMatches: () => false,
			onChange: Event.None,
		} as Partial<ISearchTreeFolderMatch> as ISearchTreeFolderMatch;
	}

	interface IRowTemplate {
		readonly actions: { context: unknown };
	}

	/** Renders each element into one recycled row, compressed below `compressedParent` if given, and records what the row's toolbar is given. */
	function recycle<T>(renderer: ITreeRenderer<T, unknown, IRowTemplate> & Partial<ICompressibleTreeRenderer<T, unknown, IRowTemplate>>, elements: readonly T[], compressedParent?: T) {
		const container = document.createElement('div');
		const template = renderer.renderTemplate(container);
		const contexts: unknown[] = [];
		// Record each value and still forward it to the real toolbar.
		let toolbarSetter: PropertyDescriptor | undefined;
		for (let proto = Object.getPrototypeOf(template.actions); proto && !toolbarSetter; proto = Object.getPrototypeOf(proto)) {
			toolbarSetter = Object.getOwnPropertyDescriptor(proto, 'context');
		}
		Object.defineProperty(template.actions, 'context', {
			set(context: unknown) {
				contexts.push(context);
				toolbarSetter?.set?.call(this, context);
			}
		});
		try {
			for (const element of elements) {
				if (compressedParent) {
					const node = { element: { elements: [compressedParent, element], incompressible: false } } as ITreeNode<ICompressedTreeNode<T>, unknown>;
					renderer.renderCompressedElements!(node, 0, template, undefined);
					renderer.disposeCompressedElements!(node, 0, template, undefined);
				} else {
					const node = { element } as ITreeNode<T, unknown>;
					renderer.renderElement(node, 0, template, undefined);
					renderer.disposeElement?.(node, 0, template, undefined);
				}
			}
			// A recycled row must keep its template, including the toolbar.
			return { contexts, toolbarAlive: !!container.querySelector('.monaco-toolbar') };
		} finally {
			renderer.disposeTemplate(template);
		}
	}

	test('recycled rows keep their template and release the previous element', () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IConfigurationService, new TestConfigurationService({ search: { showLineNumbers: false, decorations: { colors: false, badges: false } } }));
		const viewer = {};
		const searchView = {
			model: { isReplaceActive: () => false, replaceString: '' },
			getControl: () => viewer,
			isTreeLayoutViewVisible: false,
		} as unknown as SearchView;
		const labels = store.add(instantiationService.createInstance(ResourceLabels, DEFAULT_LABELS_CONTAINER));
		const renderers = {
			match: store.add(instantiationService.createInstance(MatchRenderer, searchView)),
			file: store.add(instantiationService.createInstance(FileMatchRenderer, searchView, labels)),
			folder: store.add(instantiationService.createInstance(FolderMatchRenderer, searchView, labels)),
		};
		const [match1, match2] = [createMatch('first'), createMatch('second')];
		const [file1, file2] = [createFileMatch('a.txt'), createFileMatch('b.txt')];
		const [folder1, folder2, parentFolder] = [createFolderMatch(), createFolderMatch(), createFolderMatch()];

		assert.deepStrictEqual({
			match: recycle(renderers.match, [match1, match2]),
			file: recycle(renderers.file, [file1, file2]),
			folder: recycle(renderers.folder, [folder1, folder2]),
			compressedFolder: recycle(renderers.folder, [folder1, folder2], parentFolder),
		}, {
			match: { contexts: [{ viewer, element: match1 }, undefined, { viewer, element: match2 }, undefined], toolbarAlive: true },
			file: { contexts: [{ viewer, element: file1 }, undefined, { viewer, element: file2 }, undefined], toolbarAlive: true },
			folder: { contexts: [{ viewer, element: folder1 }, undefined, { viewer, element: folder2 }, undefined], toolbarAlive: true },
			compressedFolder: { contexts: [{ viewer, element: folder1 }, undefined, { viewer, element: folder2 }, undefined], toolbarAlive: true },
		});
	});
});
