import { RemoteCapture } from '../services/RemoteCapture';

function answer(body: any, status = 200) {
  return { status, json: async () => body } as any;
}

class FakeDoc {
  hidden = false;
  private fns: Array<() => void> = [];
  addEventListener(_: string, fn: () => void) {
    this.fns.push(fn);
  }
  removeEventListener(_: string, fn: () => void) {
    this.fns = this.fns.filter((f) => f !== fn);
  }
  setHidden(h: boolean) {
    this.hidden = h;
    this.fns.forEach((f) => f());
  }
  get listeners() {
    return this.fns.length;
  }
}

describe('RemoteCapture', () => {
  let fetchMock: jest.Mock;
  let changes: Array<[boolean, Date | null]>;
  let doc: FakeDoc;

  const make = () =>
    new RemoteCapture({
      apiUrl: 'https://trace.example.com',
      headers: () => ({ 'x-api-key': 'k' }),
      onChange: (on, until) => changes.push([on, until]),
      fetchFn: () => fetchMock as any,
      doc: doc as any,
    });

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2027-01-01T10:00:00Z'));
    fetchMock = jest.fn();
    changes = [];
    doc = new FakeDoc();
  });

  afterEach(() => jest.useRealTimers());

  it('asks only with a user, with the key header, and turns on for a covered user', async () => {
    fetchMock.mockResolvedValue(answer({ detailed: true, until: '2027-01-01T11:00:00Z', poll: 900 }));
    const rc = make();
    expect(fetchMock).not.toHaveBeenCalled();
    await rc.setUser('user 7');
    expect(fetchMock).toHaveBeenCalledWith(
      'https://trace.example.com/api/capture/config?user_id=user%207',
      expect.objectContaining({ method: 'GET', headers: { 'x-api-key': 'k' } })
    );
    expect(rc.active).toBe(true);
    expect(changes).toEqual([[true, new Date('2027-01-01T11:00:00Z')]]);
    rc.dispose();
  });

  it('stays off for a user without a rule', async () => {
    fetchMock.mockResolvedValue(answer({ detailed: false, poll: 900 }));
    const rc = make();
    await rc.setUser('u2');
    expect(rc.active).toBe(false);
    expect(changes).toEqual([]);
    rc.dispose();
  });

  it('turns off on its own at the end time', async () => {
    fetchMock.mockResolvedValue(answer({ detailed: true, until: '2027-01-01T10:05:00Z', poll: 86400 }));
    const rc = make();
    await rc.setUser('u');
    jest.advanceTimersByTime(5 * 60 * 1000 + 10);
    expect(rc.active).toBe(false);
    expect(changes.map((c) => c[0])).toEqual([true, false]);
    rc.dispose();
  });

  it('asks again after the poll time from the answer, clamped to 60 s .. 24 h', async () => {
    fetchMock.mockResolvedValue(answer({ detailed: false, poll: 5 }));
    const rc = make();
    await rc.setUser('u');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(59_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    rc.dispose();

    fetchMock.mockClear();
    fetchMock.mockResolvedValue(answer({ detailed: false, poll: 10 ** 9 }));
    const rc2 = make();
    await rc2.setUser('u');
    jest.advanceTimersByTime(86_399_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    rc2.dispose();
  });

  it('uses 15 minutes when the answer has no poll time, and keeps the state when asking fails', async () => {
    fetchMock.mockResolvedValueOnce(answer({ detailed: true, until: '2027-01-01T12:00:00Z' }));
    const rc = make();
    await rc.setUser('u');
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    jest.advanceTimersByTime(899_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await Promise.resolve();
    await Promise.resolve();
    expect(rc.active).toBe(true);
    rc.dispose();
  });

  it('never carries one user\'s rule to the next user, and stops on a cleared user', async () => {
    fetchMock.mockResolvedValueOnce(answer({ detailed: true, until: '2027-01-01T12:00:00Z', poll: 900 }));
    const rc = make();
    await rc.setUser('covered');
    expect(rc.active).toBe(true);
    fetchMock.mockResolvedValueOnce(answer({ detailed: false, poll: 900 }));
    await rc.setUser('other');
    expect(rc.active).toBe(false);
    await rc.setUser(null);
    expect(rc.polling).toBe(false);
    expect(changes.map((c) => c[0])).toEqual([true, false]);
    rc.dispose();
  });

  it('ignores a late answer for the previous user', async () => {
    let resolveFirst: (v: any) => void = () => undefined;
    fetchMock.mockImplementationOnce(() => new Promise((r) => (resolveFirst = r)));
    fetchMock.mockResolvedValueOnce(answer({ detailed: false, poll: 900 }));
    const rc = make();
    const first = rc.setUser('covered');
    await rc.setUser('other');
    resolveFirst(answer({ detailed: true, until: '2027-01-01T12:00:00Z', poll: 900 }));
    await first;
    expect(rc.active).toBe(false);
    rc.dispose();
  });

  it('pauses asking while the page is hidden and asks when it is shown again', async () => {
    fetchMock.mockResolvedValue(answer({ detailed: false, poll: 60 }));
    const rc = make();
    await rc.setUser('u');
    doc.setHidden(true);
    jest.advanceTimersByTime(10 * 60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    doc.setHidden(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    rc.dispose();
  });

  it('turns off and stops listening when closed', async () => {
    fetchMock.mockResolvedValue(answer({ detailed: true, until: '2027-01-01T12:00:00Z', poll: 60 }));
    const rc = make();
    await rc.setUser('u');
    rc.dispose();
    expect(rc.active).toBe(false);
    expect(changes.map((c) => c[0])).toEqual([true, false]);
    expect(doc.listeners).toBe(0);
    jest.advanceTimersByTime(10 * 60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('ignores a rule that has already ended or a bad answer', async () => {
    fetchMock.mockResolvedValueOnce(answer({ detailed: true, until: '2026-12-31T00:00:00Z', poll: 900 }));
    const rc = make();
    await rc.setUser('u');
    expect(rc.active).toBe(false);
    rc.dispose();
    fetchMock.mockResolvedValueOnce(answer({ error: 'Invalid API key' }, 401));
    const rc2 = make();
    await rc2.setUser('u');
    expect(rc2.active).toBe(false);
    rc2.dispose();
  });
});
