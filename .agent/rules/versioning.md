---
trigger: always_on
description: 'Versioning scheme for HasNetwork CPH fork'
---

-   Always follow the versioning scheme `<main cph build>-hasnet` (for example,
    `2077.0.0-hasnet`).
-   When syncing or merging updates from upstream `agrawal-d/cph`, keep the
    upstream base version and append `-hasnet` in `package.json` and
    `package-lock.json`.
