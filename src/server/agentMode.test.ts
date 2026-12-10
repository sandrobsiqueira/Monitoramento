import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getAppMode,
  getDefaultPortForMode,
  isLoopbackOrPrivateLanIp,
} from './agentMode';

test('isLoopbackOrPrivateLanIp libera loopback e faixas privadas RFC 1918', () => {
  const allowed = [
    '127.0.0.1',
    '127.0.1.1',
    '::1',
    '::ffff:127.0.0.1',
    'localhost',
    '10.0.0.1',
    '10.81.18.124',
    '172.16.0.1',
    '172.24.10.20',
    '172.31.255.254',
    '192.168.0.1',
    '192.168.1.7',
    '::ffff:192.168.1.7',
  ];

  for (const ip of allowed) {
    assert.equal(isLoopbackOrPrivateLanIp(ip), true, `Deveria permitir ${ip}`);
  }
});

test('isLoopbackOrPrivateLanIp bloqueia IPs públicos e inválidos', () => {
  const blocked = [
    '',
    '8.8.8.8',
    '1.1.1.1',
    '172.15.255.255',
    '172.32.0.1',
    '192.169.1.1',
    '11.0.0.1',
    '200.147.67.142',
    '999.999.999.999',
  ];

  for (const ip of blocked) {
    assert.equal(isLoopbackOrPrivateLanIp(ip), false, `Deveria bloquear ${ip}`);
  }
});

test('getAppMode e getDefaultPortForMode respeitam NETPULSE_MODE (server=3000, agent=3010)', () => {
  const prev = process.env.NETPULSE_MODE;
  try {
    delete process.env.NETPULSE_MODE;
    assert.equal(getAppMode(), 'server');
    assert.equal(getDefaultPortForMode(), 3000);

    process.env.NETPULSE_MODE = 'agent';
    assert.equal(getAppMode(), 'agent');
    assert.equal(getDefaultPortForMode(), 3010);

    process.env.NETPULSE_MODE = 'server';
    assert.equal(getAppMode(), 'server');
    assert.equal(getDefaultPortForMode(), 3000);
  } finally {
    if (prev === undefined) delete process.env.NETPULSE_MODE;
    else process.env.NETPULSE_MODE = prev;
  }
});
