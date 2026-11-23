FROM python:3.12-slim

WORKDIR /app
COPY server.py qr_encoder.py ./
COPY templates/ ./templates/
COPY static/ ./static/

ENV HOST=0.0.0.0
ENV PORT=8080
EXPOSE 8080

CMD ["python", "server.py"]
