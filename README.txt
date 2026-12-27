HUONG DAN CAU HINH - WEBSITE THI TRAC NGHIEM

1. CAU TRUC DU AN
- server.js: Express server, xac thuc giao vien/hoc sinh va API.
- public/index.html: giao dien website.
- package.json: lenh npm start va cac thu vien.
- render.yaml: cau hinh Render Web Service.
- .env.example: ten cac bien moi truong mau; khong chua bi mat that.

2. TAO RENDER WEB SERVICE
Ket noi repository GitHub nay voi Render va tao Web Service (khong chon Static Site).
- Runtime: Node
- Build Command: npm install
- Start Command: npm start
- Health Check Path: /api/health
- Root Directory: de trong (thu muc goc repository).
Render Blueprint co the doc render.yaml de tao service thi-trac-nghiem-upstash.

3. BIEN MOI TRUONG BAT BUOC
Trong Render -> service thi-trac-nghiem-upstash -> Environment, tao:
- UPSTASH_REDIS_REST_URL: REST URL trong Upstash Redis.
- UPSTASH_REDIS_REST_TOKEN: REST token trong Upstash Redis.
- TEACHER_ACCESS_CODE: ma rieng toi thieu 8 ky tu, khong dung ma de doan.
Tuy chon:
- GEMINI_API_KEY: khoa Gemini neu muon may chu ho tro cham cac cau chua co dap an chuan.
Khong dat gia tri that vao GitHub, README, HTML hoac tin nhan. Khong chia se token.

4. DU LIEU VA DONG BO
- Dang nhap giao vien tren Web Service se tai du lieu Redis.
- Neu Redis chua co co so du lieu, lan dang nhap giao vien dau tien se dua du lieu local tren trinh duyet do len Redis.
- Sau do, thay doi cua giao vien duoc dong bo len Redis.
- Hoc sinh dang nhap bang so bao danh va ho ten da duoc giao vien dang ky; de thi va bai nop duoc doc/ghi qua server.
- Du lieu localStorage cu khong tu dong chuyen giua cac ten mien Render khac nhau. Neu du lieu cu chi nam tren Static Site hoac thiet bi khac, hay tai ban sao luu JSON tu trang cu va khoi phuc tren trang Web Service sau khi dang nhap giao vien. Luon giu mot ban sao luu truoc khi chuyen doi.

5. KIEM TRA
Mo https://TEN-WEB-SERVICE.onrender.com/api/health.
Ket qua mong doi: {"ok":true,"redis":"connected"}.
Neu loi 503, kiem tra UPSTASH_REDIS_REST_URL va UPSTASH_REDIS_REST_TOKEN trong Environment.
Neu trang giao dien bao HTTP 404 tai API, co the dang mo Static Site thay vi Web Service.

6. BAO MAT
- Khong dung mat khau mac dinh cong khai.
- Khong gui TEACHER_ACCESS_CODE, UPSTASH_REDIS_REST_TOKEN hoac GEMINI_API_KEY cho nguoi khac.
- Khong xoa Redis database hoac Static Site cu truoc khi da xac nhan du lieu duoc sao luu va trang Web Service hoat dong.
