/* =========================================
MindBridge storage generation tracker
(isolated world, loaded before
content-script.js)

Storage bumps a generation counter on every
Clear Memory / import and drops captures
tagged with an older one. A capture must be
tagged with the generation current when it
STARTED (when the page began its request),
not when it reaches us, or a request in
flight across a Clear would slip through.

So we keep a small log of generation values
on the document's monotonic clock
(performance.now(), which the page script
also uses for startedAt), and look up the
value at the capture's start time.

Errors are always on the safe side: a
capture that started before we knew the
generation gets null (dropped), and one that
started between a Clear and our hearing of
it gets the old value (dropped). A dropped
capture is simply re-captured by the next
fetch, navigation or popup sync.
========================================= */

window.MindBridgeGeneration = {

  create({ read, subscribe, now = () => performance.now() }) {

    // [{ at, generation }], ascending by at
    const log = []

    const record = (generation) =>
      log.push({
        at: now(),
        generation: Number.isInteger(generation) ? generation : 0
      })

    // Subscribe first: a change that lands before the initial read
    // resolves is newer than (or equal to) what the read returns
    subscribe(record)

    const ready =
      Promise.resolve()
        .then(read)
        .then(
          generation => { if (!log.length) record(generation) },
          () => {}
        )

    return {

      ready,

      // generation current at startedAt (or now, when the page
      // didn't say), or null when unknown
      at(startedAt) {

        const current = now()

        const time =
          Number.isFinite(startedAt) && startedAt <= current
            ? startedAt
            : current

        let generation = null

        for (const entry of log)
          if (entry.at <= time) generation = entry.generation

        return generation

      }

    }

  }

}
