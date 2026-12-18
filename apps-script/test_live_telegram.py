#!/usr/bin/env python3
"""피클 비서실 텔레그램 웹훅 라이브 검증 (2026-12-18).

비밀번호·토큰은 출력하지 않는다. 결과 JSON 만 찍는다.
"""
import json
import sys
import time
import urllib.parse
import urllib.request

EXEC = 'https://script.google.com/macros/s/AKfycbwxgcXblLJFzLQ2Mon2hFKZe5eS2SJTzoQt5iQIN388XnGxqr8zZtnH4jRO7xVhYX7m/exec'
KEY = 'AIzaSyDjZMP17EbEgLMQHWGMp0Wf6_9rB2d86y0'
ACC = 'work/pickle-office-auth/accounts.json'


def post(url, payload, ctype='text/plain;charset=utf-8'):
    data = json.dumps(payload).encode('utf-8') if not isinstance(payload, bytes) else payload
    req = urllib.request.Request(url, data=data, method='POST', headers={'Content-Type': ctype})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.status, r.read().decode('utf-8', 'replace')


def get(url):
    with urllib.request.urlopen(url, timeout=60) as r:
        return r.status, r.read().decode('utf-8', 'replace')


def token(email, password):
    body = json.dumps({'email': email, 'password': password, 'returnSecureToken': True}).encode()
    req = urllib.request.Request(
        'https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=' + KEY,
        data=body, method='POST', headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read())['idToken']


def main():
    accs = json.load(open(ACC, encoding='utf-8'))['accounts']
    evve = accs['evve']
    tk = token(evve['email'], evve['password'])
    out = {}
    out['get_before'] = get(EXEC)[1].strip()[:120]
    out['telegram_bogus_token'] = post(EXEC, {'action': 'telegram', 'idToken': 'bogus', 'text': 'x'})[1][:200]
    out['telegram_no_token'] = post(EXEC, {'action': 'telegram', 'text': 'x'})[1][:200]
    out['telegram_empty_text'] = post(EXEC, {'action': 'telegram', 'idToken': tk, 'text': '   '})[1][:200]
    marker = 'webhook live test %d' % int(time.time())
    t0 = time.time()
    resp = post(EXEC, {'action': 'telegram', 'idToken': tk, 'id': 'live-' + marker, 'room': 'main',
                       'from': evve['handle'], 'name': evve['name'],
                       'text': '실시간 웹훅 연결 확인 — ' + marker})[1]
    out['telegram_send'] = resp[:300]
    out['telegram_send_ms'] = int((time.time() - t0) * 1000)
    out['telegram_duplicate_same_id'] = post(EXEC, {'action': 'telegram', 'idToken': tk, 'id': 'live-' + marker,
                                                    'room': 'main', 'name': evve['name'], 'text': 'dup'})[1][:200]
    out['drive_ping_still_gated'] = post(EXEC, {'action': 'ping', 'idToken': tk})[1][:200]
    out['unknown_action_no_token'] = post(EXEC, {'action': 'nope'})[1][:160]
    print(json.dumps(out, ensure_ascii=False, indent=1))


if __name__ == '__main__':
    sys.exit(main())
