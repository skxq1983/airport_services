FROM node:22-alpine AS ui
WORKDIR /src/frontend
COPY web/frontend/package*.json ./
RUN npm ci
COPY web/frontend/ ./
RUN npm run build
FROM maven:3.9-eclipse-temurin-21 AS build
WORKDIR /src
COPY web/pom.xml .
COPY web/src src
COPY --from=ui /src/src/main/resources/static/ src/main/resources/static/
RUN mvn -B verify && cp target/*.jar /service.jar
FROM eclipse-temurin:21-jre
WORKDIR /app
COPY --from=build /service.jar app.jar
USER 10001
ENTRYPOINT ["java","-jar","app.jar"]
