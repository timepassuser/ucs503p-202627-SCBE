# SCBE — Semi Computer-Based Evaluation

SCBE is a prototype for digitizing, evaluating, publishing, and reviewing physical answer sheets. Faculty can process videos of longer booklets or images of supported quiz layouts, mark the resulting PDFs, and respond to student complaints. Quiz OCR proposes handwritten A/B/C/D answers for human review; it does not replace faculty evaluation.

## Project layout

- `code/frontend/` — React and Vite portal, including the EmbedPDF viewer.
- `code/backend/` — Node.js API and SQLite application data.
- `code/cv/` — Python, OpenCV, and PaddleOCR service.
- `code/SCBE_OCR_Templates/` — registered quiz layouts and extraction scripts.
- `code/data/` — local, gitignored database, media, PDFs, and examination formats.
- `docs/` — project documentation; reports and journals are in their respective folders.

## Run locally

Use Node.js 24 and Python 3.13. Start the following in separate terminals, from the repository root:

```bash
cd code/cv
python3.13 -m venv .venv
./.venv/bin/python -m pip install -r requirements.txt
./.venv/bin/python app.py
```

```bash
cd code/backend
npm install
npm run dev
```

```bash
cd code/frontend
npm install
npm run dev
```

Open `http://localhost:5173`. The frontend proxies `/api` and `/files` to Node on port 4000; Node calls the CV service on port 5000. Start CV before processing media. PaddleOCR may download model files on first use and can take time to initialize. If the CV environment was recreated, start it using `./.venv/bin/python` rather than an already-active shell environment.

## Typical workflow

1. Register faculty and student accounts. Faculty create courses, examinations, sets, and OCR mappings as needed.
2. Upload a video for a longer examination or images for a quiz. Quiz images are grouped into individual PDFs and processed using the detected course and set.
3. Review uncertain OCR answers and assign any unmatched sheets. Faculty can open the PDF viewer, annotate, add marks, and save the evaluation.
4. Publish the sheet to make it visible to the student. Students can view published sheets and submit complaints with annotated PDFs; faculty review and respond.

See [setup and workflow](docs/index.md), the [Node API](code/backend/README.md), [CV API](code/cv/README.md), and [OCR templates](code/SCBE_OCR_Templates/README.md).

## Amazon Linux EC2 setup

On an **Amazon Linux 2023 x86_64** instance with `sudo`, Git, network access, and sufficient disk and memory for PaddleOCR, clone the repository and run:

```bash
bash code/setup_ec2.sh
```

The script installs prerequisites, Node.js 24, Python 3.13 and application dependencies, builds the frontend, and installs `scbe-cv` and `scbe-node` systemd services. It does not reset the database or create sample accounts. An existing CV virtual environment must already use Python 3.13. Amazon Linux 2 and ARM instances are not supported by this script.

On an existing instance, if CV fails with `ImportError: libGL.so.1`, install the missing system library once with `sudo dnf install -y libglvnd-glx`, then restart CV with `sudo systemctl restart scbe-cv` and check `curl http://127.0.0.1:5000/api/health`. The setup script installs this prerequisite for new instances.

By default, Node serves the frontend and API over **HTTP on `0.0.0.0:80`**, while CV listens only on `127.0.0.1:5000`. Restrict the EC2 security-group rule for TCP 80 to trusted client IPs. This exposes an unauthenticated prototype over unencrypted HTTP: do not use real student data. An HTTPS-hosted iframe cannot load this HTTP endpoint; that requires an HTTPS domain and TLS reverse proxy.

To keep Node private instead, rerun the script with `SCBE_BIND_HOST=127.0.0.1`, then open a tunnel from your computer and visit `http://127.0.0.1:8080`:

```bash
ssh -i <key.pem> -L 8080:127.0.0.1:80 ec2-user@<ec2-host>
```

To apply an updated script on an existing instance, pull the changes, stop the old services with `sudo systemctl stop scbe-node scbe-cv`, then run `bash code/setup_ec2.sh`. The script recreates the managed service files, enables and starts them, and does not reset application data. Ensure nothing else is listening on port 80 before starting.

Check logs with `sudo journalctl -fu scbe-cv` or `sudo journalctl -fu scbe-node`; restart a service with `sudo systemctl restart scbe-cv` or `sudo systemctl restart scbe-node`. After frontend changes, rebuild with `cd code/frontend && npm ci && npm run build`; restart Node after backend changes and CV after Python changes. OCR models may download on first use.

### Automatic deployment from GitHub

`.github/workflows/deploy-ec2.yml` can deploy changes pushed to `master` to the existing EC2 checkout. First run `bash code/setup_ec2.sh` on EC2, and make sure the checkout is on `master`, has no local changes, can fetch `origin` non-interactively, and its user can run `sudo -n systemctl restart` and `sudo -n systemctl is-active` for `scbe-node.service` and `scbe-cv.service`. If the repository is private, configure a separate read-only GitHub deploy key on EC2. The instance's SSH port must be reachable from GitHub-hosted runners; restrict access as much as your networking setup permits.

Create a dedicated SSH key for GitHub Actions on your own computer and add its **public** key to the EC2 user's `~/.ssh/authorized_keys`. Keep the private key secret. Verify the EC2 SSH host key fingerprint out of band: compare `ssh-keygen -lf` on the `ssh-keyscan -t ed25519 <ec2-host>` output with `sudo ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` on EC2. After verifying, add these repository **Actions secrets** in GitHub settings:

| Secret | Value |
| --- | --- |
| `EC2_HOST` | EC2 public IP or hostname |
| `EC2_USER` | EC2 login user, normally `ec2-user` |
| `EC2_REPO_PATH` | Absolute checkout path, for example `/home/ec2-user/ucs503p-202627-SCBE` |
| `EC2_SSH_PRIVATE_KEY` | Contents of the dedicated deployment private key, including header and footer |
| `EC2_KNOWN_HOSTS` | Full verified `ssh-keyscan` output line for `EC2_HOST` |

Push the workflow and deploy script, then use **Actions → Deploy to EC2 → Run workflow** on `master` for the first deployment. Future pushes affecting frontend, backend, CV, or OCR templates trigger deployment automatically. The first deployment installs dependencies and builds all services; subsequent deployments rebuild and restart only affected components. Node's local port-80 and CV's local port-5000 health checks must pass. The script fast-forwards only, refuses a dirty checkout, never resets `code/data`, and records the last successful commit in `code/data/.last-deployed-commit`; if deployment fails, fix the issue and rerun the workflow from GitHub Actions. It does not automatically roll back failed builds or service restarts.

Changing `code/setup_ec2.sh` does not automatically update systemd units; review and rerun it separately if service configuration changes. Review deployment logs in GitHub Actions and with `sudo journalctl -fu scbe-node` or `sudo journalctl -fu scbe-cv`. The workflow uses the verified host key, so replace the `EC2_KNOWN_HOSTS` secret after a legitimate EC2 host-key change. Avoid storing SSH keys in the repository.

## Reset local test data

On the EC2 systemd deployment, run `bash code/reset_data_ec2.sh` to completely reset application data. It asks for `RESET`, stops the running SCBE services, removes accounts, database files, examination formats, uploads and PDFs, then starts only services that were running. No accounts are created; register again afterwards. The deployment lock and last-deployed marker are retained. Stop any manually started SCBE processes first. This is irreversible; back up anything needed before running it.

For local sample accounts instead, stop the Node backend first, then run `node code/quick_sample.js` from the repository root. It clears SQLite table records and files under `code/data/generated/` and `code/data/uploaded/`, then creates `test_student_one` and `test_faculty_one`, each with a password equal to its ID. Examination format files under `code/data/examinations/` are not cleared by this script.

## Prototype limitations

This is a development prototype, not a production-ready examination system. Passwords are salted and hashed, but the application does not yet implement secure session-based authentication and comprehensive access control. Do not expose it publicly or use real student records without a security review. OCR and PDF annotation behavior must be verified on representative sheets, and uncertain results must be checked by faculty.
