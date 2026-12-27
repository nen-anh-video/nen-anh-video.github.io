# ReSize bản web

Mở `index.html` bằng Chrome hoặc Edge là dùng được, không cần cài đặt. Tệp được xử lý trên máy, không tải lên mạng.

## Mã nguồn
- `index.html`, `app.css`, `app.js`: giao diện và hàng đợi xử lý
- `image.js`, `worker.js`: đổi kích thước và nén ảnh
- `pdfs.js`: đọc PDF, chuyển trang thành ảnh, nén PDF. Mức nén nằm ở bảng `LEVEL`
- `media.js`: nén video, âm thanh. Mức nén nằm ở bảng `V` và `A` đầu tệp
- `files.js`: đọc thư mục, ghi đè có sao lưu, tải về
- `sw.js`, `manifest.webmanifest`: cài lên màn hình điện thoại và dùng không cần mạng khi đưa lên địa chỉ https. Mỗi lần cập nhật phải đổi số phiên bản `V` trong `sw.js`

## Thư viện kèm theo (thư mục `lib`)
Mediabunny và @mediabunny/mp3-encoder 1.66.8 (MPL-2.0, https://mediabunny.dev); UPNG.js, utif2, gifuct-js, gifenc, fflate (MIT); PDF.js 6.5.438 (Apache-2.0, https://mozilla.github.io/pdf.js) kèm phông Liberation (OFL), Foxit (BSD); pdf-lib 1.17.1 (MIT). Phông Be Vietnam Pro (OFL).
