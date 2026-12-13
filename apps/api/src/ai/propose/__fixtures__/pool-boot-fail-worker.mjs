// A worker that cannot start (a broken build, a missing dependency): it throws while loading and never sends `ready`.
throw new Error('cannot start');
