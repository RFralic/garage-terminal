Test-only certificates for tests/alexa.test.js, made with openssl (valid ~100 years).
Not real and not trusted by anything: the tests pass `root.pem` as the only trusted root.
`leaf.key` signs test request bodies; the root and intermediate keys were thrown away.
- chain.pem: leaf for echo-api.amazon.com + intermediate (like Amazon's)
- chain-wrong-host.pem: same, but the leaf is for example.com
