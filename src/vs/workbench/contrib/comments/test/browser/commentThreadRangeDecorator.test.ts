/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IRange, Range } from '../../../../../editor/common/core/range.js';
import { CommentThread, CommentThreadCollapsibleState } from '../../../../../editor/common/languages.js';
import { withTestCodeEditor } from '../../../../../editor/test/browser/testCodeEditor.js';
import { ICommentInfo, ICommentService } from '../../browser/commentService.js';
import { CommentThreadRangeDecorator } from '../../browser/commentThreadRangeDecorator.js';

suite('CommentThreadRangeDecorator', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('removes the previous listeners when the comment threads are updated', () => {
		withTestCodeEditor('first line\nsecond line', {}, editor => {
			const onDidChangeCurrentCommentThread = store.add(new Emitter<CommentThread | undefined>());
			const onDidUpdateCommentThreads = store.add(new Emitter<never>());
			const onDidChangeCollapsibleState = store.add(new Emitter<CommentThreadCollapsibleState | undefined>());
			const decorator = store.add(new CommentThreadRangeDecorator(new class extends mock<ICommentService>() {
				override readonly onDidChangeCurrentCommentThread = onDidChangeCurrentCommentThread.event;
				override readonly onDidUpdateCommentThreads = onDidUpdateCommentThreads.event;
			}));
			const thread = new class extends mock<CommentThread<IRange>>() {
				override readonly isDisposed = false;
				override readonly range = new Range(1, 1, 2, 5);
				override readonly collapsibleState = CommentThreadCollapsibleState.Expanded;
				override readonly onDidChangeCollapsibleState = onDidChangeCollapsibleState.event;
			};
			const commentInfo = new class extends mock<ICommentInfo<IRange>>() {
				override readonly threads = [thread];
			};

			decorator.update(editor, [commentInfo]);
			onDidChangeCollapsibleState.fire(CommentThreadCollapsibleState.Expanded);
			onDidChangeCollapsibleState.fire(CommentThreadCollapsibleState.Expanded);

			const listeners: DisposableStore = Reflect.get(decorator, 'threadCollapseStateListeners');
			const listenerCount = Reflect.get(listeners, '_toDispose')?.size;
			decorator.dispose();

			assert.deepStrictEqual({
				listenerCount,
				hasListenersAfterDispose: onDidChangeCollapsibleState.hasListeners()
			}, {
				listenerCount: 1,
				hasListenersAfterDispose: false
			});
		});
	});
});
