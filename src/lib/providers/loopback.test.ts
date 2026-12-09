import { describe, expect, it } from 'vitest';
import { loopbackAddress } from './loopback';

describe('a server address on this machine', () => {
  it('takes http or https on localhost or 127.0.0.1, any port and path, as a base URL', () => {
    expect(loopbackAddress(' http://localhost:11434/v1/ ')).toEqual({ address: 'http://localhost:11434/v1' });
    expect(loopbackAddress('https://127.0.0.1:8443/api/v1')).toEqual({ address: 'https://127.0.0.1:8443/api/v1' });
    expect(loopbackAddress('LOCALHOST:1234/v1')).toEqual({ address: 'http://localhost:1234/v1' });
    expect(loopbackAddress('http://localhost')).toEqual({ address: 'http://localhost' });
  });
  it('refuses every other host, however it is written', () => {
    for (const s of ['http://192.168.1.5:11434/v1', 'https://api.example.com/v1', 'http://localhost.example.com/v1', 'http://[::1]:11434/v1', 'http://0.0.0.0:8000/v1', 'ftp://localhost/v1', 'file:///v1'])
      expect(loopbackAddress(s), s).toEqual({ problem: 'notLoopback' });
  });
  it('refuses credentials, a query or a fragment, and what is not an address', () => {
    for (const s of ['http://user:pw@localhost:11434/v1', 'http://localhost:11434/v1?key=x', 'http://localhost:11434/v1#a']) expect(loopbackAddress(s), s).toEqual({ problem: 'extras' });
    for (const s of ['', 'http://localhost:port/v1', 'http://']) expect(loopbackAddress(s), s).toEqual({ problem: 'notUrl' });
  });
});
