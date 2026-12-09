export function createPreviewSeeks({ ready, signal, present, onPresent }) {
  let wanted;
  let pending;

  async function drain() {
    try {
      await ready;
      while (wanted && !signal.aborted) {
        const { time, settle } = wanted;
        wanted = null;
        try {
          await present(time, settle);
        } catch (error) {
          if (signal.aborted) return;
          if (!wanted) throw error;
        }
        if (!wanted && !signal.aborted) onPresent();
      }
    } finally {
      wanted = null;
      pending = null;
    }
  }

  return {
    request(time, settle) {
      if (signal.aborted) return Promise.resolve();
      wanted = { time, settle };
      pending ??= drain();
      return pending;
    },
    pending: () => pending,
  };
}
