/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IExtensionIdentifier } from '../../../extensions/common/extensions.js';
import { groupByExtension } from '../../common/extensionManagementUtil.js';

suite('Extension Management Util', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('groupByExtension groups by uuid, or by id ignoring case, in the order of first occurrence', () => {
		const extensions: (IExtensionIdentifier & { name: string })[] = [
			{ name: 'a', id: 'pub.A' },
			{ name: 'b', id: 'pub.b', uuid: '1' },
			{ name: 'a2', id: 'PUB.a', uuid: '2' },
			{ name: 'b2', id: 'pub.renamed', uuid: '1' },
			{ name: 'c', id: 'pub.c', uuid: '3' },
			{ name: 'c2', id: 'pub.c', uuid: '4' },
			{ name: 'b3', id: 'pub.renamed' },
			{ name: 'a3', id: 'pub.a', uuid: '5' },
		];

		const groups = groupByExtension(extensions, e => e).map(group => group.map(e => e.name));

		// 'a3' has the id of 'a' (no uuid) and of 'a2' (another uuid): it joins the first group it matches.
		// 'c' and 'c2' share an id but have different uuids.
		assert.deepStrictEqual(groups, [['a', 'a2', 'a3'], ['b', 'b2', 'b3'], ['c'], ['c2']]);
	});
});
