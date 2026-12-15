# Tests that earn their place

A test written after the code tends to assert whatever the code does now, bug included. A test is worth keeping when it would fail if the behaviour it names broke.

## Writing them

- Take expected values from the spec, the bug report or the person rather than from the code's current output, which includes its bugs.
- For a bug fix, write the test that reproduces the bug first and watch it fail; then fix.
- Test through the public interface and check resulting state, so a refactor that keeps behaviour keeps the tests green.
- Prefer the real dependency when it is fast and deterministic, then real infrastructure in a container, then a fake. Mock only what you do not own (third-party APIs, the clock, randomness, hardware), ideally behind your own thin wrapper.
- Every scenario should be one a real caller can produce. The exception is hostile input at a trust boundary, which must be tested.
- Cover the risky paths the change touches: boundaries, error paths, denied authorization, money and data-integrity failures. Use property-based tests for parsers, serializers and invariants.
- Skip trivial wiring, framework behaviour and private helpers already covered through the public interface.
- Keep tests deterministic: seeded randomness, no sleeps.

## Fit to the project

- Library: tests through its public API, plus property-based tests.
- Web app or API: mostly HTTP-level tests against a real database, external services stubbed at the network edge.
- CLI: run the real binary and check exit codes and output.
- Frontend: user-like component tests with the network stubbed.
- Games and engine-bound code: move logic out of the engine layer and test it there; leave feel and visuals to a person.

## Before calling tests done

1. Each new test was seen to fail with the code under test broken.
2. Expected values trace to the spec or bug report.
3. Every changed assertion has a requirement change behind it.
4. No test was deleted, skipped, loosened or wrapped to swallow its failure.
5. Production code does not special-case test inputs.
6. Mocks sit only at boundaries you do not own.
7. Snapshots are small and every changed line was read.
8. The report names the exact test command and its result.

Where the project's language has a cheap mutation tool (cargo-mutants, Stryker, mutmut, PIT), running it on the changed lines is the strongest single check that tests can fail.
