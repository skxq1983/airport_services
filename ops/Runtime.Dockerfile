FROM eclipse-temurin:21-jre
ARG SERVICE
WORKDIR /app
COPY dist/${SERVICE}.jar app.jar
USER 10001
ENTRYPOINT ["java","-jar","app.jar"]
