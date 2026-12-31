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

	function createView() {
		const onDidChangeVisibility = store.add(new Emitter<boolean>());
		const onDispose = store.add(new Emitter<void>());
		const webviewView = new class extends mock<WebviewView>() {
			override webview = new (mock<IOverlayWebview>())();
			override onDidChangeVisibility = onDidChangeVisibility.event;
			override onDispose = onDispose.event;
			override dispose() { }
		};
		return { onDidChangeVisibility, onDispose, webviewView };
	}

	async function resolveViews() {
		const calls: string[] = [];
		const views = [createView(), createView()];
		const webviewViewService = store.add(new WebviewViewService());
		const mainThreadViews = store.add(new MainThreadWebviewsViews(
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
		mainThreadViews.$registerWebviewViewProvider({ id: new ExtensionIdentifier('publisher.extension'), location: URI.file('/extension') }, 'test', { serializeBuffersForPostMessage: false });
		for (const { webviewView } of views) {
			await webviewViewService.resolve('test', webviewView, CancellationToken.None);
		}
		return { calls, mainThreadViews, views };
	}

	test('removes the listeners from the view when the extension host is stopped', async () => {
		const { mainThreadViews, views: [view] } = await resolveViews();
		assert.deepStrictEqual([view.onDidChangeVisibility.hasListeners(), view.onDispose.hasListeners()], [true, true]);

		mainThreadViews.dispose();

		assert.deepStrictEqual([view.onDidChangeVisibility.hasListeners(), view.onDispose.hasListeners()], [false, false]);
	});

	test('forwards view events until the view is disposed', async () => {
		const { calls, views: [view, otherView] } = await resolveViews();

		view.onDidChangeVisibility.fire(false);
		view.onDispose.fire();
		view.onDidChangeVisibility.fire(true);
		otherView.onDidChangeVisibility.fire(false);

		assert.deepStrictEqual(calls, ['resolve', 'resolve', 'visible: false', 'dispose', 'visible: false']);
	});
});
