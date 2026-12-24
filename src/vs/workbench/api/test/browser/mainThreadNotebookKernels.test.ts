/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { mock } from '../../../test/common/workbenchTestServices.js';
import { ExtHostNotebookKernelsShape } from '../../common/extHost.protocol.js';
import { SingleProxyRPCProtocol } from '../common/testRPCProtocol.js';
import { TestMainThreadNotebookKernels } from './TestMainThreadNotebookKernels.js';

suite('MainThreadNotebookKernels', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('removes the registration of a kernel together with the kernel', async () => {
		const kernels = store.add(new TestMainThreadNotebookKernels(SingleProxyRPCProtocol(new class extends mock<ExtHostNotebookKernelsShape>() { })));
		await kernels.addKernel('open'); // handle 0
		// eslint-disable-next-line local/code-no-bracket-notation-for-identifiers -- Inspect owned registrations without exposing test-only API.
		const registrations = kernels.instance['_disposables']['_toDispose'];
		const initialRegistrations = [...registrations];

		for (let handle = 1; handle <= 3; handle++) {
			await kernels.addKernel(`removed-${handle}`);
			kernels.instance.$removeKernel(handle);
		}

		assert.deepStrictEqual([...registrations], initialRegistrations);
		assert.deepStrictEqual(['open', 'removed-1', 'removed-2', 'removed-3'].map(id => !!kernels.getKernel(id)), [true, false, false, false]);
	});
});
