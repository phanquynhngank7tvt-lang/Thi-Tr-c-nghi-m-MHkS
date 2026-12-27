HUONG DAN CAU HINH - WEBSITE THI TRAC NGHIEM UPSTASH

1. CẤU TRÚC
- index.html: giao diện website, phải nằm cùng thư mục gốc với server.js (server.js phục vụ index.html từ thư mục public).
- server.js: máy chủ Node.js kết nối Upstash Redis.
- package.json: khai báo thư viện và lệnh chạy (bắt buộc giữ).
- render.yaml: cấu hình triển khai Render và 4 biến môi trường.

LƯU Ý: Khi tải lên GitHub, tạo thư mục public rồi chuyển index.html vào trong public/. Cấu trúc chính xác:
  server.js
  package.json
  render.yaml
  README.txt
  public/index.html

2. CẤU HÌNH RENDER
Tạo Web Service/Blueprint từ GitHub. Build Command: npm install. Start Command: npm start.
Trong Environment, nhập riêng:
UPSTASH_REDIS_REST_URL = URL REST trong Upstash
UPSTASH_REDIS_REST_TOKEN = Token REST trong Upstash
TEACHER_ACCESS_CODE = mã giáo viên tự đặt, tối thiểu 8 ký tự
GEMINI_API_KEY = API key Gemini (nếu dùng AI)
Không gửi các khóa bí mật này cho người khác hoặc dán vào mã HTML.

3. KIỂM TRA
Sau khi Render deploy xong, mở https://TEN-MIEN-RENDER/api/health.
Nếu thấy {"ok":true,"redis":"connected"} là máy chủ đã kết nối Redis.

4. TỆP CẤU HÌNH
render.yaml là tệp cấu hình triển khai duy nhất ngoài package.json (package.json bắt buộc để Node cài thư viện và chạy máy chủ). Các quy tắc bỏ qua node_modules, .env và .DS_Store có thể đặt trong .gitignore nếu bạn tạo GitHub repo; .gitignore không bắt buộc cho Render chạy.
