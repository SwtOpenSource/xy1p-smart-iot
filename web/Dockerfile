FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app.py .
COPY static ./static
ARG APP_BUILD=dev
ENV DATA_DIR=/data TZ=Asia/Taipei APP_BUILD=$APP_BUILD
VOLUME /data
EXPOSE 8080
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8080"]
