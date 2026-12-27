FROM golang:1.22-alpine AS build
WORKDIR /app
COPY main.go .
RUN go build -o /checkout-service main.go

FROM alpine:3.20
RUN adduser -D -u 10001 repolab
USER repolab
COPY --from=build /checkout-service /checkout-service
EXPOSE 8080
CMD ["/checkout-service"]
