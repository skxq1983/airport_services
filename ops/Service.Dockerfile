FROM maven:3.9-eclipse-temurin-21 AS build
ARG SERVICE
WORKDIR /src
COPY ${SERVICE}/ ./
RUN mvn -B verify && cp target/*.jar /service.jar
FROM eclipse-temurin:21-jre
WORKDIR /app
COPY --from=build /service.jar app.jar
USER 10001
ENTRYPOINT ["java","-jar","app.jar"]
