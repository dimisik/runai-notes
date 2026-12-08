# runai-notes

Personal notes on how [NVIDIA Run:ai](https://github.com/dsx-ai-factory/run-ai) works on Kubernetes, worked out from its open-source code.

**Read the page:** https://dimisik.github.io/runai-notes/

It covers:

- the control plane and the cluster side, and the services in each
- how a cluster joins the control plane with a one-time bootstrap token
- the life of a workload, from submission to a pod on a GPU node
- how projects become KAI scheduler queues
- the Helm charts involved, and where things live when you explore with k9s

Deep dives, one dependency each: what Run:ai uses it for, how it checks for it, and what breaks without it.

- [Prometheus](https://dimisik.github.io/runai-notes/prometheus.html)
- [GPU Operator](https://dimisik.github.io/runai-notes/gpu-operator.html)
- [Knative](https://dimisik.github.io/runai-notes/knative.html)

`index.html` is self-contained; the deep-dive pages share `notes.css`. Open them in a browser locally, or use the live site above.

Unofficial; not affiliated with or endorsed by NVIDIA.
