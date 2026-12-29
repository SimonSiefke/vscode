/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { ExtensionIdentifier } from '../../../../platform/extensions/common/extensions.js';
import { NullTelemetryService } from '../../../../platform/telemetry/common/telemetryUtils.js';
import { IOverlayWebview } from '../../../contrib/webview/browser/webview.js';
import { WebviewView, WebviewViewService } from '../../../contrib/webviewView/browser/webviewViewService.js';
import { MainThreadWebviews } from '../../browser/mainThreadWebviews.js';
import { MainThreadWebviewsViews } from '../../browser/mainThreadWebviewViews.js';
import { ExtHostWebviewViewsShape } from '../../common/extHost.protocol.js';
import { SingleProxyRPCProtocol } from '../common/testRPCProtocol.js';

suite('MainThreadWebviewsViews', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	async function resolveView() {
		const calls: string[] = [];
		const onDidChangeVisibility = store.add(new Emitter<boolean>());
		const onDispose = store.add(new Emitter<void>());
		const webviewViewService = store.add(new WebviewViewService());
		const views = store.add(new MainThreadWebviewsViews(
			SingleProxyRPCProtocol(new class extends mock<ExtHostWebviewViewsShape>() {
				override async $resolveWebviewView() { calls.push('resolve'); }
				override $onDidChangeWebviewViewVisibility(_handle: string, visible: boolean) { calls.push(`visible: ${visible}`); }
				override $disposeWebviewView() { calls.push('dispose'); }
			}),
			new class extends mock<MainThreadWebviews>() {
				override addWebview() { }
			},
			NullTelemetryService,
			webviewViewService,
		));
		views.$registerWebviewViewProvider({ id: new ExtensionIdentifier('publisher.extension'), location: URI.file('/extension') }, 'test', { serializeBuffersForPostMessage: false });
		await webviewViewService.resolve('test', new class extends mock<WebviewView>() {
			override webview = new class extends mock<IOverlayWebview>() {
				override state = undefined;
				override options = {};
			};
			override title = undefined;
			override onDidChangeVisibility = onDidChangeVisibility.event;
			override onDispose = onDispose.event;
			override dispose() { }
		}, CancellationToken.None);
		return { calls, onDidChangeVisibility, onDispose, views };
	}

	test('removes the listeners from the view when the extension host is stopped', async () => {
		const { onDidChangeVisibility, onDispose, views } = await resolveView();
		assert.deepStrictEqual([onDidChangeVisibility.hasListeners(), onDispose.hasListeners()], [true, true]);

		views.dispose();

		assert.deepStrictEqual([onDidChangeVisibility.hasListeners(), onDispose.hasListeners()], [false, false]);
	});

	test('forwards view events until the view is disposed', async () => {
		const { calls, onDidChangeVisibility, onDispose } = await resolveView();

		onDidChangeVisibility.fire(false);
		onDispose.fire();
		onDidChangeVisibility.fire(true);

		assert.deepStrictEqual(calls, ['resolve', 'visible: false', 'dispose']);
	});
});
