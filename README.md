# AnomalyLab trên Render

Hướng dẫn triển khai và chạy thử cho môn Điện toán đám mây.

- [Repo triển khai Cloud](https://github.com/AnDpTri/anomalylab-cloud), nhánh `main`. Repo là private. Người triển khai cần quyền truy cập GitHub hoặc bản mã nguồn Cloud trong bài nộp.
- **Mã nguồn đầy đủ** — [AnomalyLab trên Google Drive của môn Học sâu](https://drive.google.com/drive/folders/1uSK-58CRZTm-ZDGZ_gmnZ9pgLAxHiwxN). Mở thư mục MaNguon.
- [Địa chỉ triển khai của nhóm](https://anomalylab.onrender.com/) và [đường dẫn kiểm tra dịch vụ](https://anomalylab.onrender.com/health).

## 1. Mã nguồn và dữ liệu cần có

| Tệp hoặc thư mục | Vai trò |
| --- | --- |
| `server.py` | Máy chủ FastAPI, phục vụ giao diện và các API. |
| `requirements.txt` | Các thư viện Python để chạy máy chủ. |
| `web/` | Giao diện của ứng dụng. |
| `precomputed/` | Danh mục, ảnh mẫu, kết quả suy luận và điểm kiểm thử đã tính sẵn. Giữ nguyên cả thư mục này khi đóng gói. |
| `Dockerfile`, `.dockerignore` | Cách đóng gói bản web thành Docker image và danh sách tệp loại khỏi bản dựng. |
| `render.yaml` | Cấu hình Render Blueprint cho web service Docker, gói Free, vùng Singapore và health check `/health`. |

Bản Cloud đọc kết quả đã tính sẵn bằng mô hình trên máy cục bộ. Người dùng chọn ảnh mẫu ngay trong giao diện. Máy chủ web không cần GPU, checkpoint, API key hay các gói dữ liệu lớn để chạy demo. Nếu cần truy xuất dữ liệu gốc, dùng [MVTec AD](https://www.mvtec.com/research-teaching/datasets/mvtec-ad) (CC BY-NC-SA 4.0) và [VisA](https://registry.opendata.aws/visa/) (CC BY 4.0). Dự án gốc có `scripts/export_cloud.py` để tạo lại dữ liệu demo từ ảnh mẫu, gói mô hình và bộ đệm cục bộ.

## 2. Chạy thử trên Windows

Cài Python 3.11, mở PowerShell tại thư mục chứa `server.py`, rồi chạy:

```powershell
py -3.11 -m venv ..\.venv-anomalylab-cloud
& ..\.venv-anomalylab-cloud\Scripts\python.exe -m pip install -r requirements.txt
& ..\.venv-anomalylab-cloud\Scripts\python.exe server.py
```

Giữ cửa sổ đó mở. Trên trình duyệt, mở [ứng dụng cục bộ](http://localhost:10000/) và [health check cục bộ](http://localhost:10000/health). Dừng máy chủ bằng `Ctrl+C`. Nếu cổng 10000 đang được dùng, đặt `$env:PORT = '10001'` trước khi chạy `server.py` và mở URL với cổng tương ứng.

Nếu có Docker Desktop và Docker engine đang chạy, có thể chạy cùng cấu hình đóng gói dùng trên Render:

```powershell
docker build -t anomalylab-cloud .
docker run --rm -p 127.0.0.1:10000:10000 anomalylab-cloud
```

## 3. Triển khai trên Render

1. Đăng nhập [Render Dashboard](https://dashboard.render.com/) và kết nối tài khoản GitHub có quyền đọc repo triển khai. Nếu triển khai từ bài nộp, đưa mã nguồn Cloud lên repo GitHub của mình và giữ `render.yaml`, `Dockerfile`, `server.py`, `web/` và `precomputed/` tại thư mục gốc repo.
2. Để tạo dịch vụ mới, chọn **New → Blueprint**, kết nối repo triển khai, chọn nhánh `main` và đường dẫn `render.yaml`. Xem cấu hình rồi chọn **Deploy Blueprint**.
3. Để quay lại trên dịch vụ hiện có, mở dịch vụ `anomalylab` trong Dashboard. Nếu đã chủ động tạm dừng dịch vụ trước khi quay, bấm **Resume** để bật lại. Theo dõi **Events**. Nếu chưa có lượt build mới và bạn muốn quay quá trình build, chọn **Manual Deploy → Deploy latest commit**.
4. Theo dõi **Events** và **Logs** cho đến khi deploy thành công. Render dùng `Dockerfile` để dựng image. Máy chủ lắng nghe trên `0.0.0.0` theo biến `PORT` mà Render cung cấp. Nếu deploy lỗi, xem dòng lỗi đầu tiên trong log và kiểm tra repo có đủ `precomputed/`.
5. Dùng URL mà Dashboard hiển thị. Mở `/health` ở cuối URL đó. Với bộ dữ liệu demo đi kèm, phản hồi mong đợi là HTTP 200 và nội dung:

```json
{"status":"ok","results":300}
```

HTTP 503 kèm trang **Service Suspended** cho biết dịch vụ đang bị tạm dừng. Xem [hướng dẫn Blueprint](https://render.com/docs/infrastructure-as-code#setup) và [xử lý lỗi 503 trên Render](https://render.com/docs/troubleshooting-deploys).

## 4. Chạy thử và quay video nộp

1. Mở OBS, thêm nguồn **Window Capture**, chọn cửa sổ Chrome và bật **Capture Cursor**. Trong **Settings → Output → Recording**, chọn **High Quality, Medium File Size**. Chọn định dạng **Hybrid MP4** nếu có và đặt thư mục ghi ở ổ D. Bấm **Start Recording** để ghi vào máy.
2. Quay repo Cloud và hai tệp `Dockerfile`, `render.yaml`, rồi quay bước kết nối Blueprint hoặc thao tác deploy lại trên dịch vụ có sẵn.
3. Quay **Events** hoặc **Logs** tới khi deploy báo thành công. Mở URL web và `/health` để thấy phản hồi JSON thật.
4. Mở web, chọn một lô ảnh mẫu ở **Hàng kiểm định**, chọn một ảnh và bấm **Quét ảnh**. Cho thấy kết quả và bản đồ nhiệt nếu ca đó có bản đồ để hiển thị. Giữ phương pháp **Conformal** và mức `α = 5%` theo cấu hình demo. Bản Cloud trả kết quả đã tính sẵn, còn nạp ảnh ngoài và suy luận mới cần bản chạy cục bộ.
5. Bấm **Stop Recording**. Mở MP4 vừa ghi và kiểm tra chữ, con trỏ và đoạn kết quả có đọc được.

## 5. Đóng gói bài nộp

Nén chung thành **một tệp ZIP hoặc RAR** rồi tải lên thư mục Google Drive của lớp.

- **Mã nguồn Cloud** gồm tệp chạy, giao diện, cấu hình Docker và Render cùng thư mục `precomputed/`.
- **Dữ liệu** gồm dữ liệu demo đi kèm mã nguồn. Với bộ dữ liệu gốc dung lượng lớn, đính kèm liên kết nguồn ở mục 1.
- **Hướng dẫn** gồm tệp `README.md` này.
- **Video** gồm MP4 quay quá trình triển khai và chạy thử.
- **Slide** gồm tệp PowerPoint `.pptx` của nhóm.

Khi sao chép thư mục mã nguồn để nén, bỏ thư mục ẩn `.git`, môi trường ảo, bộ nhớ đệm và các tệp chứa thông tin đăng nhập.
