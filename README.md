# AnomalyLab: bản web chỉ xem

Phục vụ kết quả đã tính trước bằng mô hình thật trên máy cục bộ. Không nạp mô hình khi chạy.
Thời gian suy luận hiển thị được đo trên máy cục bộ, không phải trên máy chủ web.

    python server.py                     # http://localhost:10000
    docker build -t anomalylab . && docker run -m 512m -p 10000:10000 anomalylab

Ảnh mẫu: MVTec AD (CC BY-NC-SA 4.0, chỉ phi thương mại) và VisA (CC BY 4.0).
Tạo lại dữ liệu: `python scripts/export_cloud.py` ở dự án gốc.
