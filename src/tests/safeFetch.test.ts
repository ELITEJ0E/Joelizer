import { assertPublicHttpUrl, isPrivateAddress } from '../../server/safeFetch';
import assert from 'node:assert/strict';
for (const bad of ['http://localhost/x','http://127.0.0.1/','http://169.254.169.254/latest','http://10.1.2.3/','http://[::1]/','file:///etc/passwd','http://192.168.1.1/','http://user:pw@example.com/'])
  await assert.rejects(assertPublicHttpUrl(bad), undefined, bad);
assert.equal(isPrivateAddress('8.8.8.8'), false); assert.equal(isPrivateAddress('::ffff:10.0.0.1'), true);
assert.equal((await assertPublicHttpUrl('https://93.184.216.34/a')).hostname, '93.184.216.34');
console.log('safeFetch address checks passed');
