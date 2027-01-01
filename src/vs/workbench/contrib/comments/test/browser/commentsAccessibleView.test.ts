/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CommentThread } from '../../../../../editor/common/languages.js';
import { IView } from '../../../../common/views.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { TestViewsService, workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { CommentsAccessibleView } from '../../browser/commentsAccessibleView.js';
import { CommentsMenus } from '../../browser/commentsTreeViewer.js';
import { CommentsPanel } from '../../browser/commentsView.js';
import { CommentNode } from '../../common/commentModel.js';

suite('CommentsAccessibleView', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => sinon.restore());

	test('disposes the menus together with their provider', () => {
		const focusedCommentNode = new CommentNode('test', 'test', URI.file('/file.ts'), { body: 'test', uniqueIdInThread: 1, userName: 'test' }, upcastPartial<CommentThread>({ threadId: '1', canReply: true }));
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IViewsService, new class extends TestViewsService {
			override getActiveViewWithId<T extends IView>(): T {
				return upcastPartial<CommentsPanel>({ focusedCommentNode }) as IView as T;
			}
		});
		const dispose = sinon.spy(CommentsMenus.prototype, 'dispose');
		const view = store.add(new CommentsAccessibleView());

		const disposeCounts = [1, 2].map(() => {
			instantiationService.invokeFunction(accessor => view.getProvider(accessor))?.dispose();
			return dispose.callCount;
		});
		view.dispose();

		assert.deepStrictEqual({ disposeCounts, afterViewDisposed: dispose.callCount }, { disposeCounts: [1, 2], afterViewDisposed: 2 });
	});
});
