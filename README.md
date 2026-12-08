# runai-notes

Personal notes on how [NVIDIA Run:ai](https://github.com/dsx-ai-factory/run-ai) works on Kubernetes, worked out from its open-source code.

**Read the page:** https://dimisik.github.io/runai-notes/

It covers:

- the control plane and the cluster side, and the services in each
- how a cluster joins the control plane with a one-time bootstrap token
- the life of a workload, from submission to a pod on a GPU node
- how projects become KAI scheduler queues
- the Helm charts involved, and where things live when you explore with k9s

`index.html` is a single self-contained page: open it in a browser locally, or use the live site above.

Unofficial; not affiliated with or endorsed by NVIDIA.
