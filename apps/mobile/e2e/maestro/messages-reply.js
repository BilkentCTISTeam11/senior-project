/* global http, json, MESSAGE_BODY, VENDOR_PASSWORD, output */
// Signs in as the seeded vendor Mera Form (owner of ince-ahsap-sandalye); VENDOR_PASSWORD comes from the flow (-e).
var api = 'http://localhost:3000/api/v1';
var login = http.post(api + '/auth/login', {
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: 'mera-form@vendor.keyif.local', password: VENDOR_PASSWORD })
});
if (login.status !== 200) throw new Error('Seed vendor sign-in failed');
var token = json(login.body).accessToken;
var headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
var inbox = http.get(api + '/vendor/inquiries', { headers: headers });
if (inbox.status !== 200) throw new Error('Could not read vendor inbox');
var threads = json(inbox.body);
var thread = threads.filter(function (item) { return item.lastMessage && item.lastMessage.body === MESSAGE_BODY; })[0];
if (!thread) throw new Error('New inquiry missing from vendor inbox');
var reply = http.post(api + '/inquiries/' + thread.id + '/messages', { headers: headers, body: JSON.stringify({ body: 'Maestro vendor reply' }) });
if (reply.status !== 201) throw new Error('Vendor reply failed');
output.threadId = thread.id;
